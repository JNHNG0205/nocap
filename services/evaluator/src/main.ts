import { pathToFileURL } from 'node:url'
import type { Hex } from 'viem'
import { TxFailedError, createIpfsClient, createSepoliaClient, createTachiClient, type ChainClient, type IpfsClient, type Signer } from '@nocap/shared'
import { loadConfig } from './config.js'
import { openStore, type Store } from './store.js'
import { createServer } from './server.js'
import { createRateLimiter } from './ratelimit.js'
import { checkAvailability } from './availability.js'
import { nextAction } from './core/schedule.js'
import { evaluate, rejectDecision } from './core/evaluate.js'
import { createClaudeJudge, createOpenRouterJudge } from './llm/judge.js'
import { LlmUnavailableError } from './errors.js'
import { checkKeysApproved, pollChain, readJobState } from './watcher.js'
import { sendVerdict } from './verdict.js'
import type { Decision, JobKey, Judge } from './types.js'

export const TICK_MS = 10_000
/** Reverting sends per job before we stop trying it (until restart), so a persistent revert can't burn gas every tick. */
export const MAX_REVERTS = 3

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
  /** True once shutdown started: the tick stops between jobs. */
  stopping?: () => boolean
}
export type ChainCtx = { client: ChainClient; escrow: Hex; marginSec: bigint; startBlock: bigint }

const running = new WeakSet<ChainClient>()
// In-memory, per store (a restart resets both).
const reverts = new WeakMap<Store, Map<string, number>>()
const expiredRead = new WeakMap<Store, Set<string>>()
const perStore = <T>(m: WeakMap<Store, T>, s: Store, init: () => T): T => {
  if (!m.has(s)) m.set(s, init())
  return m.get(s)!
}
const jk = (k: JobKey) => `${k.chainId}:${k.escrow.toLowerCase()}:${k.jobId}`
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
    const n = await pollChain(client, store, escrow, chain.startBlock, log)
    if (n) log(`${client.name}: ${n} job(s) updated`)
  } catch (e) {
    log(`${client.name}: poll failed (${errMsg(e)}); acting on stored jobs`) // deadlines don't wait for the RPC
  }

  const addr = { main: client.addressOf(keys.main), backup: client.addressOf(keys.backup) }
  const revertCount = perStore(reverts, store, () => new Map<string, number>())
  const expired = perStore(expiredRead, store, () => new Set<string>())
  for (const job of store.openJobs(client.chainId)) {
    if (deps.stopping?.()) return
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
      const view = { ...job, availability, hasValidReveal: reveal !== null }
      const action = nextAction(now, view, addr, marginSec)
      if (action.kind === 'wait') continue
      if (action.kind === 'done') {
        // Both windows are over without our verdict: the plaintext goes now. Record the chain's state once
        // per process (a refunded job leaves openJobs; one still awaiting claimRefund is just skipped).
        store.purgeReveal(job)
        if (!expired.has(jk(job))) {
          expired.add(jk(job))
          store.setState(job, (await readJobState(client, escrow, job.jobId)).state)
        }
        continue
      }
      if ((revertCount.get(jk(job)) ?? 0) >= MAX_REVERTS) {
        log(`${tag}: ${MAX_REVERTS} reverted sends, not sending again until restart`)
        continue
      }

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
      // `now` was sampled before availability, the judge and IPFS: re-check the window right before sending.
      const again = nextAction(deps.now(), view, addr, marginSec)
      if (!('signer' in again) || again.kind !== action.kind || again.signer !== action.signer) {
        log(`${tag}: window moved while deciding (${action.kind} → ${again.kind}), not sending this tick`)
        continue
      }
      let tx: Hex | null
      try {
        tx = await sendVerdict(client, escrow, keys[action.signer], decision, ipfs, store)
      } catch (e) {
        if (e instanceof TxFailedError) revertCount.set(jk(job), (revertCount.get(jk(job)) ?? 0) + 1)
        throw e
      }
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
  if (!cfg.openRouterApiKey && !cfg.anthropicApiKey) throw new Error('OPENROUTER_API_KEY or ANTHROPIC_API_KEY is required')
  if (!(cfg.pinataJwt || cfg.ipfsApiUrl) || !cfg.ipfsGatewayUrl)
    throw new Error('PINATA_JWT_SECRET + PINATA_GATEWAY_URL, or IPFS_API_URL + IPFS_GATEWAY_URL, are required')

  const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`)
  let stopping = false
  const store = openStore(cfg.dbPath)
  const deps: TickDeps = {
    store,
    ipfs: createIpfsClient({ apiUrl: cfg.ipfsApiUrl, pinataJwt: cfg.pinataJwt, gatewayUrl: cfg.ipfsGatewayUrl }),
    judge: cfg.openRouterApiKey
      ? createOpenRouterJudge({ apiKey: cfg.openRouterApiKey, model: cfg.model })
      : createClaudeJudge({ apiKey: cfg.anthropicApiKey!, model: cfg.model }),
    keys: { main: { privateKey: cfg.mainKey }, backup: { privateKey: cfg.backupKey } },
    codeRef: cfg.codeRef,
    now: () => BigInt(Math.floor(Date.now() / 1000)),
    log,
    stopping: () => stopping,
  }
  const configured: ChainCtx[] = cfg.chains.map((c) => ({
    client: c.name === 'sepolia' ? createSepoliaClient({ rpcUrl: c.rpcUrl }) : createTachiClient({ baseUrl: c.rpcUrl }),
    escrow: c.escrow,
    marginSec: c.marginSec,
    startBlock: c.startBlock,
  }))
  const chains: ChainCtx[] = []
  for (const c of configured) {
    log(`${c.client.name}: escrow ${c.escrow}, main ${c.client.addressOf(deps.keys.main)}, backup ${c.client.addressOf(deps.keys.backup)}`)
    try {
      await checkKeysApproved(c.client, c.escrow, deps.keys, log)
      chains.push(c)
    } catch (e) {
      log(`ERROR ${c.client.name}: not starting this chain (${errMsg(e)})`)
    }
  }
  if (!chains.length) throw new Error('no chain started: see the ERROR lines above (evaluator keys not approved, or registry unreadable)')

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

  const stop = async (sig: string) => {
    if (stopping) {
      log(`${sig} again: exiting now`)
      process.exit(1)
    }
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
