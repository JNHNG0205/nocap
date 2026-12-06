// A demo seller agent: takes job requests over HTTP, delivers through the escrow, and runs the
// evaluation watcher. All demo sellers are team-run test actors (CLAUDE.md invariant 7).
//
// Request flow (agreed with the team): the buyer funds a job, then POSTs the request plaintext to
// `/jobs/:jobId/request`. The seller only works if the request and its own agent-context hash to
// the on-chain specHash, so no authentication is needed.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { createServer, type Server } from 'node:http'
import { deliver, readJob, requestEvaluation, specHash, type DisputeReveal, type ToolContext } from '@nocap/agent-tools'
import { JobState } from '@nocap/shared/escrow'

export type SellerConfig = {
  name: string
  ctx: ToolContext
  /** Exact agent-context record string (TRD 7.2); specHash is computed over it. */
  agentContext: string
  /** Minimum job amount, in token units. */
  price: bigint
  /** Produces the deliverable for a request. Throw to refuse the job. */
  produce: (request: string) => Promise<string>
  /** Where delivered jobs and their dispute reveals are kept (contains secrets; gitignored). */
  stateFile: string
  /** The watcher requests evaluation once this many seconds or fewer are left before confirmDeadline. */
  evaluateWhenSecondsLeft: number
  /** Hands the reveal to the evaluator after requestEvaluation (TRD 4.2): postReveal, or the Anvil stand-in. */
  sendReveal: (reveal: DisputeReveal) => Promise<void>
  log?: (msg: string) => void
}

type Delivered = Omit<DisputeReveal, 'chainId' | 'escrow' | 'jobId'> & { cid: string; status: 'submitted' | 'evaluation-requested' | 'revealed' | 'settled' }
type SellerState = Record<string, Delivered>

export class RefusedError extends Error {}

export function createSeller(cfg: SellerConfig) {
  const log = cfg.log ?? ((m: string) => console.log(`[${cfg.name}] ${m}`))
  const me = cfg.ctx.wallet.account.address.toLowerCase()

  // Held in memory and written through on every change: concurrent requests must not overwrite each other.
  const state: SellerState = existsSync(cfg.stateFile) ? JSON.parse(readFileSync(cfg.stateFile, 'utf8')) : {}
  const load = () => state
  const save = (s: SellerState) => {
    mkdirSync(dirname(cfg.stateFile), { recursive: true })
    writeFileSync(cfg.stateFile, JSON.stringify(s, null, 2))
  }

  /** Check the job on-chain, produce, deliver, and keep the reveal. */
  async function handleRequest(jobId: bigint, request: string) {
    const job = await readJob(cfg.ctx, jobId, (j) => j.state === JobState.Funded) // our RPC node may not have the fund yet
    if (job.seller.toLowerCase() !== me) throw new RefusedError(`job ${jobId} is not for ${cfg.name}`)
    if (job.state !== JobState.Funded) throw new RefusedError(`job ${jobId} is not Funded`)
    if (job.amount < cfg.price) throw new RefusedError(`job ${jobId} pays ${job.amount}, price is ${cfg.price}`)
    if (specHash(request, cfg.agentContext) !== job.specHash) throw new RefusedError(`job ${jobId}: request does not match specHash`)
    const deliverable = await cfg.produce(request)
    const d = await deliver(cfg.ctx, { jobId, content: deliverable })
    const s = load()
    s[jobId.toString()] = { request, agentContext: cfg.agentContext, deliverable, ephPriv: d.ephPriv, nonce: d.nonce, cid: d.cid, status: 'submitted' }
    save(s)
    log(`delivered job ${jobId} (${d.cid})`)
    return { jobId: jobId.toString(), cid: d.cid, txHash: d.txHash }
  }

  /** One watcher pass: request evaluation for every submitted job the buyer hasn't confirmed in time. */
  async function watchOnce() {
    const s = load()
    const now = (await cfg.ctx.client.getBlock()).timestamp
    for (const [id, d] of Object.entries(s)) {
      if (d.status === 'settled') continue
      const jobId = BigInt(id)
      const job = await readJob(cfg.ctx, jobId)
      if (job.state === JobState.Submitted && d.status === 'submitted') {
        const left = job.confirmDeadline - now
        if (left < 0n) {
          log(`job ${id}: confirmDeadline passed before evaluation was requested`)
        } else if (left <= BigInt(cfg.evaluateWhenSecondsLeft)) {
          await requestEvaluation(cfg.ctx, { jobId })
          d.status = 'evaluation-requested'
          save(s)
          log(`job ${id}: buyer didn't confirm, evaluation requested (${left}s left)`)
        }
      }
      if (job.state === JobState.UnderEvaluation && d.status === 'evaluation-requested') {
        const { cid: _cid, status: _status, ...reveal } = d
        try {
          await cfg.sendReveal({ chainId: cfg.ctx.addresses.chainId, escrow: cfg.ctx.addresses.escrow, jobId, ...reveal })
          d.status = 'revealed' // sent once
          save(s)
        } catch (e) {
          // Retried next pass. Don't throw: later jobs may still need requestEvaluation before their deadline.
          log(`job ${id}: reveal not delivered, retrying: ${e instanceof Error ? e.message : e}`)
        }
      }
      if (job.state >= JobState.Completed) {
        d.status = 'settled'
        save(s)
      }
    }
  }

  function listen(port: number): Promise<Server> {
    const server = createServer(async (req, res) => {
      const reply = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      const m = req.method === 'POST' && req.url?.match(/^\/jobs\/(\d+)\/request$/)
      if (!m) return reply(404, { error: 'POST /jobs/:jobId/request' })
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 64_000) return reply(413, { error: 'request too large' })
      }
      try {
        const { request } = JSON.parse(body)
        if (typeof request !== 'string') return reply(400, { error: 'body must be {"request": string}' })
        reply(200, await handleRequest(BigInt(m[1]), request))
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        log(`refused: ${msg}`)
        reply(e instanceof RefusedError ? 409 : 500, { error: msg })
      }
    })
    return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
  }

  /** Runs watchOnce every `ms` until stopped. */
  function startWatcher(ms: number) {
    let busy = false
    const t = setInterval(async () => {
      if (busy) return
      busy = true
      try {
        await watchOnce()
      } catch (e) {
        log(`watcher error: ${e instanceof Error ? e.message : e}`)
      } finally {
        busy = false
      }
    }, ms)
    return () => clearInterval(t)
  }

  return { handleRequest, watchOnce, listen, startWatcher }
}

/**
 * sendReveal for C's evaluator: POST <evaluatorUrl>/reveal with the DisputeReveal as JSON, chainId and
 * jobId as decimal strings (C's services/evaluator/src/server.ts; TRD 4.2 leaves the transport open). The reveal holds
 * the ephemeral key that decrypts the delivery, so only HTTPS, or plain HTTP to this machine.
 * Throws on a non-2xx reply; the watcher retries on its next pass.
 */
export function postReveal(evaluatorUrl: string) {
  const base = new URL(evaluatorUrl.replace(/\/+$/, '') + '/')
  if (base.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
    throw new Error(`EVALUATOR_URL must be https (the reveal is secret): ${evaluatorUrl}`)
  }
  const url = new URL('reveal', base).toString()
  return async (reveal: DisputeReveal) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...reveal, chainId: reveal.chainId.toString(), jobId: reveal.jobId.toString() }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new Error(`evaluator refused the reveal for job ${reveal.jobId}: HTTP ${res.status} ${await res.text().catch(() => '')}`)
  }
}
