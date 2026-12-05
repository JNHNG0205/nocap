import { pathToFileURL } from 'node:url'
import type { Hex } from 'viem'
import { createIpfsClient, createSepoliaClient, createTachiClient, type ChainClient, type IpfsClient, type Signer } from '@nocap/shared'
import { loadConfig } from './config.js'
import { openStore, type Store } from './store.js'
import { createServer } from './server.js'
import { createRateLimiter } from './ratelimit.js'
import { checkAvailability } from './availability.js'
import { nextAction } from './core/schedule.js'
import { evaluate, rejectDecision } from './core/evaluate.js'
import { createClaudeJudge } from './llm/judge.js'
import { LlmUnavailableError } from './errors.js'
import { pollChain } from './watcher.js'
import { sendVerdict } from './verdict.js'
import type { Decision, Judge } from './types.js'

export const TICK_MS = 10_000

export type TickDeps = {
  store: Store
  ipfs: IpfsClient
  judge: Judge
  keys: { main: Signer; backup: Signer }
  codeRef: string
  /** Unix seconds. */
  now: () => bigint
  /** Never pass keys, reveals or plaintext here. */
  log: (msg: string) => void
}
export type ChainCtx = { client: ChainClient; escrow: Hex; marginSec: bigint; startBlock: bigint }

const running = new WeakSet<ChainClient>()
const errMsg = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e))

/**
 * One pass for one chain: poll new jobs, check availability of pending ones, then per open job
 * nextAction → evaluate/reject → sendVerdict. A tick already running for that chain makes this a no-op
 * (no overlapping sends). One job's failure never stops the others or the loop.
 */
export async function tick(deps: TickDeps, chain: ChainCtx): Promise<void> {
  const { client } = chain
  if (running.has(client)) return
  running.add(client)
  try {
    await runTick(deps, chain)
  } finally {
    running.delete(client)
  }
}

async function runTick(deps: TickDeps, chain: ChainCtx): Promise<void> {
  const { store, ipfs, judge, keys, codeRef, log } = deps
  const { client, escrow, marginSec } = chain
  try {
    const n = await pollChain(client, store, escrow, chain.startBlock)
    if (n) log(`${client.name}: ${n} job(s) updated`)
  } catch (e) {
    log(`${client.name}: poll failed (${errMsg(e)}); acting on stored jobs`) // deadlines don't wait for the RPC
  }

  const addr = { main: client.addressOf(keys.main), backup: client.addressOf(keys.backup) }
  for (const job of store.openJobs(client.chainId)) {
    if (job.escrow.toLowerCase() !== escrow.toLowerCase()) continue
    const tag = `${client.name} job ${job.jobId}`
    try {
      const now = deps.now()
      let availability = job.availability
      if (availability === 'pending' && now < job.finalDeadline - marginSec) {
        availability = await checkAvailability(ipfs, job.deliveryCid, job.ciphertextHash)
        if (availability !== 'pending') store.setAvailability(job, availability)
      }
      const reveal = store.getReveal(job)
      const action = nextAction(now, { ...job, availability, hasValidReveal: reveal !== null }, addr, marginSec)
      if (action.kind === 'done' || action.kind === 'wait') continue

      const evaluator = addr[action.signer]
      let decision: Decision
      if (action.kind === 'reject') {
        decision = rejectDecision(action.code, { job, evaluator, codeRef, availability })
      } else {
        try {
          decision = await evaluate({ job, reveal: reveal!, evaluator, codeRef }, judge)
        } catch (e) {
          if (e instanceof LlmUnavailableError) log(`${tag}: judge unavailable, retry next tick`)
          else log(`${tag}: evaluate skipped (${errMsg(e)})`)
          continue
        }
      }
      const tx = await sendVerdict(client, escrow, keys[action.signer], decision, ipfs, store)
      log(tx ? `${tag}: ${decision.outcome} sent by ${action.signer} ${client.explorerTx(tx)}` : `${tag}: already settled, nothing sent`)
    } catch (e) {
      log(`${tag}: ${errMsg(e)}`)
    }
  }
}

/** Wires config, both chains, both keys, the store and the HTTP server. */
export async function main(env: Record<string, string | undefined> = process.env): Promise<void> {
  const cfg = loadConfig(env)
  if (!cfg.chains.length) throw new Error('no chain enabled: set SEPOLIA_ESCROW and/or TACHI_ESCROW')
  if (!cfg.anthropicApiKey) throw new Error('ANTHROPIC_API_KEY is required')
  if (!cfg.ipfsApiUrl || !cfg.ipfsGatewayUrl) throw new Error('IPFS_API_URL and IPFS_GATEWAY_URL are required')

  const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`)
  const store = openStore(cfg.dbPath)
  const deps: TickDeps = {
    store,
    ipfs: createIpfsClient({ apiUrl: cfg.ipfsApiUrl, gatewayUrl: cfg.ipfsGatewayUrl }),
    judge: createClaudeJudge({ apiKey: cfg.anthropicApiKey, model: cfg.model }),
    keys: { main: { privateKey: cfg.mainKey }, backup: { privateKey: cfg.backupKey } },
    codeRef: cfg.codeRef,
    now: () => BigInt(Math.floor(Date.now() / 1000)),
    log,
  }
  const chains: ChainCtx[] = cfg.chains.map((c) => ({
    client: c.name === 'sepolia' ? createSepoliaClient({ rpcUrl: c.rpcUrl }) : createTachiClient({ baseUrl: c.rpcUrl }),
    escrow: c.escrow,
    marginSec: c.marginSec,
    startBlock: c.startBlock,
  }))
  for (const c of chains)
    log(`${c.client.name}: escrow ${c.escrow}, main ${c.client.addressOf(deps.keys.main)}, backup ${c.client.addressOf(deps.keys.backup)}`)

  const server = createServer({
    store,
    chains: chains.map((c) => ({ chainId: c.client.chainId, escrow: c.escrow })),
    limiter: createRateLimiter({ perMinute: 30 }),
    trustProxy: env.TRUST_PROXY === '1',
    health: () => ({
      ok: true,
      chains: chains.map((c) => ({ name: c.client.name, lastBlock: store.getCursor(c.client.chainId)?.toString() ?? null })),
    }),
  })
  server.listen(cfg.port, () => log(`evaluator listening on :${cfg.port}`))

  const inflight = new Set<Promise<void>>()
  const run = (c: ChainCtx) => {
    const p = tick(deps, c).catch((e) => log(`${c.client.name}: tick failed (${errMsg(e)})`))
    inflight.add(p)
    void p.finally(() => inflight.delete(p))
  }
  const timers = chains.map((c) => {
    run(c)
    return setInterval(() => run(c), TICK_MS)
  })

  let stopping = false
  const stop = async (sig: string) => {
    if (stopping) return
    stopping = true
    log(`${sig}: stopping`)
    timers.forEach(clearInterval)
    await new Promise((r) => server.close(r))
    await Promise.allSettled([...inflight]) // let an in-flight send reach markDecided
    store.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void stop('SIGINT'))
  process.on('SIGTERM', () => void stop('SIGTERM'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(`evaluator failed to start: ${errMsg(e)}`)
    process.exit(1)
  })
