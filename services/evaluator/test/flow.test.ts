import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { x25519 } from '@noble/curves/ed25519.js'
import { bytesToHex, hexToBytes, type Hex } from 'viem'
import { privateKeyToAddress } from 'viem/accounts'
import { JobState, ciphertextHash, encryptDelivery, hashFromReasonCid, reasonCid, specHash, type ReasonDoc, type Signer } from '@nocap/shared'
import { openStore, type Store } from '../src/store.js'
import { createServer } from '../src/server.js'
import { LlmUnavailableError } from '../src/errors.js'
import { tick, type ChainCtx, type TickDeps } from '../src/main.js'
import { pollChain } from '../src/watcher.js'
import { sendVerdict } from '../src/verdict.js'
import { rejectDecision } from '../src/core/evaluate.js'
import type { Judge, JudgeResult, JobView, Reveal } from '../src/types.js'
import { AGENT_CONTEXT, BUYER_PRIV, DELIVERABLE, EPH_PRIV, NONCE, REQUEST } from './fixture.js'
import { FakeChain, FakeIpfs } from './helpers/fake-chain.js'

const MAIN: Signer = { privateKey: ('0x' + 'a1'.repeat(32)) as Hex }
const BACKUP: Signer = { privateKey: ('0x' + 'b2'.repeat(32)) as Hex }
const MAIN_ADDR = privateKeyToAddress(MAIN.privateKey).toLowerCase() as Hex
const BACKUP_ADDR = privateKeyToAddress(BACKUP.privateKey).toLowerCase() as Hex
const OTHER_ADDR = '0x000000000000000000000000000000000000dead' as Hex
const ESCROW = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed' as Hex
const CODE_REF = 'git:0123456789abcdef'
const SEPOLIA = 11155111n
const MARGIN = 60n
// Window A ends at 1000-60 = 940; last tick of A at 930. Window B is [1001, 1940) (Escrow: takeover only after evalDeadline).
const EVAL_DEADLINE = 1_000n
const FINAL_DEADLINE = 2_000n

/** A job whose on-chain hashes match DELIVERABLE encrypted for (chainId, escrow, jobId), plus the IPFS blob. */
function mkJob(o: { chainId?: bigint; jobId?: bigint; assigned?: Hex; deliveryCid?: string } = {}) {
  const chainId = o.chainId ?? SEPOLIA
  const jobId = o.jobId ?? 1n
  const buyerPub = x25519.getPublicKey(hexToBytes(BUYER_PRIV))
  const blob = encryptDelivery({ plaintext: DELIVERABLE, buyerPub, ephPriv: hexToBytes(EPH_PRIV), nonce: hexToBytes(NONCE), chainId, escrow: ESCROW, jobId })
  const job: JobView = {
    chainId, escrow: ESCROW, jobId,
    buyerEncKey: bytesToHex(buyerPub),
    specHash: specHash(REQUEST, AGENT_CONTEXT),
    ciphertextHash: ciphertextHash(blob),
    deliveryCid: o.deliveryCid ?? `bafkreidelivery${chainId}x${jobId}`,
    assignedEvaluator: o.assigned ?? MAIN_ADDR,
    evalDeadline: EVAL_DEADLINE,
    finalDeadline: FINAL_DEADLINE,
    state: JobState.UnderEvaluation,
  }
  const reveal: Reveal = { request: REQUEST, agentContext: AGENT_CONTEXT, deliverable: DELIVERABLE, ephPriv: EPH_PRIV, nonce: NONCE }
  return { job, reveal, blob }
}

const judgeOf = (verdict: JudgeResult['verdict']): Judge => async () => ({
  verdict, reason: `stub ${verdict}`, raw: `{"verdict":"${verdict}"}`, model: 'stub', promptVersion: ('0x' + 'ab'.repeat(32)) as Hex,
})

let dir: string
let store: Store
let ipfs: FakeIpfs
let chain: FakeChain
let ctx: ChainCtx
let now: bigint
let judge: Judge
let deps: TickDeps

/** On-chain reasonHash → CID → reason.json on IPFS (and back: the CID decodes to the same hash). */
const reasonOf = (hash: Hex): ReasonDoc => {
  const cid = reasonCid(hash)
  expect(hashFromReasonCid(cid)).toBe(hash)
  const bytes = ipfs.blobs.get(cid)
  if (!bytes) throw new Error('reason not in ipfs')
  return JSON.parse(new TextDecoder().decode(bytes))
}
function setup(c: FakeChain = new FakeChain({ chainId: SEPOLIA, escrow: ESCROW })) {
  chain = c
  ctx = { client: chain, escrow: ESCROW, marginSec: MARGIN, startBlock: 0n }
}
/** EvaluationRequested scans (readJob's backward JobFunded/JobSubmitted lookups filtered out). */
const scans = () =>
  chain.logQueries.filter((q) => q.topics?.length === 1).map(({ fromBlock, toBlock }) => ({ fromBlock, toBlock }))
/** Puts the job on chain and its ciphertext on IPFS. */
function request(j: ReturnType<typeof mkJob>, c = chain) {
  ipfs.blobs.set(j.job.deliveryCid, j.blob)
  c.requestEvaluation(j.job)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nocap-flow-'))
  store = openStore(join(dir, 'e.sqlite'))
  ipfs = new FakeIpfs()
  now = 100n
  judge = judgeOf('pass')
  deps = { store, ipfs, judge: (r, d) => judge(r, d), keys: { main: MAIN, backup: BACKUP }, codeRef: CODE_REF, now: () => now, log: () => {} }
  setup()
})
afterEach(() => {
  try { store.close() } catch { /* already closed */ }
  rmSync(dir, { recursive: true, force: true })
})

describe('flow (fake chain + IPFS)', () => {
  test('valid reveal → one complete; reasonHash ↔ CID round-trip; plaintext purged', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    expect(store.getJob(j.job)?.state).toBe(JobState.UnderEvaluation)
    expect(chain.sends).toHaveLength(0) // no reveal yet, well before the margin

    expect(store.putReveal(j.job, j.reveal)).toBe(true)
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(1)
    const s = chain.sends[0]
    expect([s.fn, s.jobId, s.from, s.ok, s.to]).toEqual(['complete', 1n, MAIN_ADDR, true, ESCROW])
    const reason = reasonOf(s.reasonHash)
    expect(reason.verdict).toBe('complete')
    expect(reason.evaluator.toLowerCase()).toBe(MAIN_ADDR)
    expect(reason.checks.availability.ok).toBe(true)
    expect(reason.code).toBe(CODE_REF)
    expect(store.getReveal(j.job)).toBeNull()
    expect(store.getJob(j.job)?.verdictTx).toMatch(/^0x[0-9a-f]{64}$/)

    await tick(deps, ctx) // decided: never again
    expect(chain.sends).toHaveLength(1)
  })

  test('junk reveal discarded by POST /reveal, then valid reveal → complete', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    const srv: Server = createServer({ store, chains: [{ chainId: SEPOLIA, escrow: ESCROW }], health: () => ({ ok: true }) })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const post = (r: Reveal) =>
      fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/reveal`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chainId: SEPOLIA.toString(), escrow: ESCROW, jobId: '1', ...r }),
      })
    try {
      expect((await post({ ...j.reveal, deliverable: '{"tempC":0}' })).status).toBe(422)
      await tick(deps, ctx)
      expect(chain.sends).toHaveLength(0)
      expect((await post(j.reveal)).status).toBe(202)
    } finally {
      await new Promise((r) => srv.close(r))
    }
    await tick(deps, ctx)
    expect(chain.sends.map((s) => s.fn)).toEqual(['complete'])
  })

  test('no reveal → reject NO_VALID_REVEAL at the margin, availability.ok false while pending', async () => {
    const j = mkJob()
    ipfs.getMode = 'down'
    chain.requestEvaluation(j.job)
    now = EVAL_DEADLINE - MARGIN - 11n
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    now = EVAL_DEADLINE - MARGIN - 10n
    await tick(deps, ctx)
    expect(chain.sends.map((s) => [s.fn, s.from])).toEqual([['reject', MAIN_ADDR]])
    const reason = reasonOf(chain.sends[0].reasonHash)
    expect(reason.rejectCode).toBe('NO_VALID_REVEAL')
    expect(reason.checks.availability.ok).toBe(false)
    expect(store.getJob(j.job)?.availability).toBe('pending')
  })

  test('IPFS bytes do not match ciphertextHash → reject UNAVAILABLE right away', async () => {
    const j = mkJob()
    ipfs.getMode = 'wrong'
    chain.requestEvaluation(j.job)
    store.putReveal(j.job, j.reveal) // even with a valid reveal
    await tick(deps, ctx)
    expect(chain.sends.map((s) => s.fn)).toEqual(['reject'])
    const reason = reasonOf(chain.sends[0].reasonHash)
    expect([reason.rejectCode, reason.checks.availability.ok]).toEqual(['UNAVAILABLE', false])
  })

  test('judge unsure → reject RELEVANCE_UNSURE', async () => {
    judge = judgeOf('unsure')
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    await tick(deps, ctx)
    expect(chain.sends.map((s) => s.fn)).toEqual(['reject'])
    expect(reasonOf(chain.sends[0].reasonHash).rejectCode).toBe('RELEVANCE_UNSURE')
  })

  test('LLM outage → no verdict on any tick; verdict once it recovers', async () => {
    judge = async () => {
      throw new LlmUnavailableError('529')
    }
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    for (let i = 0; i < 3; i++) await tick(deps, ctx)
    now = EVAL_DEADLINE - MARGIN - 10n // even on the last tick of the window: outage is never a verdict
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    expect(store.getReveal(j.job)).not.toBeNull()
    judge = judgeOf('pass')
    await tick(deps, ctx)
    expect(chain.sends.map((s) => s.fn)).toEqual(['complete'])
  })

  test('settled by the other key before send → nothing sent, job marked done', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    chain.setState(1n, JobState.Completed)
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    expect(store.getJob(j.job)?.state).toBe(JobState.Completed)
    expect(store.openJobs(SEPOLIA)).toHaveLength(0)
    expect(store.getReveal(j.job)).toBeNull() // (c) plaintext purged although the verdict was not ours
    expect(store.getJob(j.job)?.verdictTx).toBeNull()
  })

  test('settled while our tx is in flight (revert) → no crash, no retry', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    chain.onSend = (id) => chain.setState(id, JobState.Rejected)
    await tick(deps, ctx)
    expect(chain.sends.map((s) => s.ok)).toEqual([false])
    expect(store.getJob(j.job)?.state).toBe(JobState.Rejected)
    expect(store.getReveal(j.job)).toBeNull()
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(1)
  })

  test('(a) our tx landed but the RPC timed out → re-read sees it settled; plaintext purged, no resend', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    chain.onSend = (id) => {
      chain.setState(id, JobState.Completed)
      throw new Error('receipt timeout')
    }
    await tick(deps, ctx)
    expect(store.getReveal(j.job)).toBeNull()
    expect(store.getJob(j.job)?.state).toBe(JobState.Completed)
    expect(store.openJobs(SEPOLIA)).toHaveLength(0)
    chain.onSend = undefined
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
  })

  test('(b) LLM outage through both windows → done: plaintext purged; refunded job leaves openJobs', async () => {
    judge = async () => {
      throw new LlmUnavailableError('down')
    }
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    for (const t of [930n, 1_930n]) {
      now = t
      await tick(deps, ctx)
    }
    expect(store.getReveal(j.job)).not.toBeNull()
    now = FINAL_DEADLINE - MARGIN // past the last window: done
    const reads = chain.calls
    await tick(deps, ctx)
    expect(store.getReveal(j.job)).toBeNull()
    expect(chain.sends).toHaveLength(0)
    expect(store.openJobs(SEPOLIA)).toHaveLength(1) // nobody has claimed the refund yet
    await tick(deps, ctx)
    expect(chain.calls - reads).toBe(1) // read once per process, not every tick
    chain.setState(1n, JobState.Refunded) // claimRefund
    store.close()
    store = openStore(join(dir, 'e.sqlite'))
    deps = { ...deps, store }
    await tick(deps, ctx) // after a restart the job is read again and leaves openJobs
    expect(store.getJob(j.job)?.state).toBe(JobState.Refunded)
    expect(store.openJobs(SEPOLIA)).toHaveLength(0)
    expect(chain.sends).toHaveLength(0)
  })

  test('clock passes the window while the judge runs → not sent this tick; backup sends in Window B', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    now = EVAL_DEADLINE - MARGIN - 10n // last tick of Window A
    judge = async (r, d) => {
      now = EVAL_DEADLINE - MARGIN + 1n // the LLM retries took us past the margin
      return judgeOf('pass')(r, d)
    }
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    expect(store.getReveal(j.job)).not.toBeNull()
    judge = judgeOf('pass')
    now = EVAL_DEADLINE + 1n
    await tick(deps, ctx)
    expect(chain.sends.map((s) => s.from)).toEqual([BACKUP_ADDR])
  })

  test('persistent revert → at most MAX_REVERTS sends per job until restart', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    chain.revertAll = true
    for (let i = 0; i < 6; i++) await tick(deps, ctx)
    expect(chain.sends.map((s) => s.ok)).toEqual([false, false, false])
    expect(store.getReveal(j.job)).not.toBeNull() // still UnderEvaluation on chain: not settled
  })

  test('stopping → tick does no further jobs', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    await tick({ ...deps, stopping: () => true }, ctx)
    expect(chain.sends).toHaveLength(0)
  })

  test('sendVerdict returns null for a settled job and throws on an IPFS CID mismatch', async () => {
    const j = mkJob()
    request(j)
    await pollChain(chain, store, ESCROW)
    const d = rejectDecision('NO_VALID_REVEAL', { job: j.job, evaluator: MAIN_ADDR, codeRef: CODE_REF, availability: 'pending' })
    ipfs.lieCid = 'bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    await expect(sendVerdict(chain, ESCROW, MAIN, d, ipfs, store)).rejects.toThrow(/CID/)
    expect(chain.sends).toHaveLength(0)
    ipfs.lieCid = undefined
    chain.setState(1n, JobState.Refunded)
    expect(await sendVerdict(chain, ESCROW, MAIN, d, ipfs, store)).toBeNull()
    expect(chain.sends).toHaveLength(0)
  })

  test('sendVerdict: jobs() from a node behind EvaluationRequested → nothing stored or purged; next tick sends', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    chain.setState(1n, JobState.Submitted) // the node answering eth_call is behind the requestEvaluation block
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    expect(store.getJob(j.job)?.state).toBe(JobState.UnderEvaluation)
    expect(store.getReveal(j.job)).not.toBeNull()
    chain.setState(1n, JobState.UnderEvaluation)
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(1)
  })

  test('own verdict → the stored state follows the chain (Completed / Rejected)', async () => {
    const a = mkJob({ jobId: 1n })
    const b = mkJob({ jobId: 2n })
    request(a)
    request(b)
    await tick(deps, ctx)
    store.putReveal(a.job, a.reveal)
    await tick(deps, ctx)
    const d = rejectDecision('NO_VALID_REVEAL', { job: b.job, evaluator: MAIN_ADDR, codeRef: CODE_REF, availability: 'ok' })
    expect(await sendVerdict(chain, ESCROW, MAIN, d, ipfs, store)).not.toBeNull()
    expect(chain.sends.map((s) => [s.fn, s.jobId, s.ok])).toEqual([['complete', 1n, true], ['reject', 2n, true]])
    expect(store.getJob(a.job)?.state).toBe(JobState.Completed)
    expect(store.getJob(b.job)?.state).toBe(JobState.Rejected)
  })

  test('concurrent ticks on one chain → one send', async () => {
    const j = mkJob()
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    await Promise.all([tick(deps, ctx), tick(deps, ctx)])
    expect(chain.sends).toHaveLength(1)
  })

  test('restart resumes from the stored block; getLogs ranges ≤ 2000 blocks; no duplicate send', async () => {
    const j = mkJob()
    chain.block = 4_499n
    request(j) // block 4500
    await tick(deps, ctx)
    expect(scans()).toEqual([
      { fromBlock: 0n, toBlock: 1_999n },
      { fromBlock: 2_000n, toBlock: 3_999n },
      { fromBlock: 4_000n, toBlock: 4_500n },
    ])
    store.putReveal(j.job, j.reveal)
    await tick(deps, ctx) // complete at block 4501
    expect(chain.sends).toHaveLength(1)

    store.close()
    store = openStore(join(dir, 'e.sqlite'))
    deps = { ...deps, store }
    chain.logQueries = []
    await tick(deps, ctx)
    expect(scans()).toEqual([{ fromBlock: 4_501n, toBlock: 4_501n }])
    expect(chain.sends).toHaveLength(1)
    expect(store.getJob(j.job)?.verdictTx).not.toBeNull()
  })

  test('backup key acts only in its window', async () => {
    judge = async () => {
      throw new LlmUnavailableError('down')
    }
    const j = mkJob({ assigned: MAIN_ADDR })
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    for (const t of [100n, 930n, 950n, 999n]) {
      now = t
      await tick(deps, ctx) // main's window (outage) and the gap: nothing
    }
    expect(chain.sends).toHaveLength(0)
    judge = judgeOf('pass')
    now = 990n // the gap between windows: nobody acts
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    now = EVAL_DEADLINE // exactly evalDeadline: still the gap
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    now = EVAL_DEADLINE + 1n // Window B: the key that was not assigned
    await tick(deps, ctx)
    expect(chain.sends.map((s) => [s.fn, s.from])).toEqual([['complete', BACKUP_ADDR]])
    expect(reasonOf(chain.sends[0].reasonHash).evaluator.toLowerCase()).toBe(BACKUP_ADDR)
  })

  test('job assigned to another evaluator: we wait in Window A, main acts in Window B', async () => {
    const j = mkJob({ assigned: OTHER_ADDR })
    request(j)
    await tick(deps, ctx)
    store.putReveal(j.job, j.reveal)
    await tick(deps, ctx)
    expect(chain.sends).toHaveLength(0)
    now = EVAL_DEADLINE + 1n
    await tick(deps, ctx)
    expect(chain.sends.map((s) => s.from)).toEqual([MAIN_ADDR])
  })

  test('two chains, same jobId → tracked independently; Tachi uses its own addressOf', async () => {
    const TACHI = 1413695561n
    const tachiAddr = (s: Signer) => (s.privateKey === MAIN.privateKey ? '0x00000000000000000000000000000000000071a1' : '0x00000000000000000000000000000000000071b2') as Hex
    const tachi = new FakeChain({ chainId: TACHI, escrow: ESCROW, name: 'tachi-signet', addressOf: tachiAddr })
    const tctx: ChainCtx = { client: tachi, escrow: ESCROW, marginSec: 180n, startBlock: 0n }
    const a = mkJob({ chainId: SEPOLIA })
    const b = mkJob({ chainId: TACHI, assigned: tachiAddr(MAIN) })
    request(a)
    request(b, tachi)
    await tick(deps, ctx)
    await tick(deps, tctx)
    store.putReveal(b.job, b.reveal) // only the Tachi job gets a reveal
    await tick(deps, ctx)
    await tick(deps, tctx)
    expect(chain.sends).toHaveLength(0)
    expect(tachi.sends.map((s) => [s.fn, s.from])).toEqual([['complete', tachiAddr(MAIN)]])
    expect(reasonOf(tachi.sends[0].reasonHash).chainId).toBe(TACHI.toString())
    expect(store.getJob(a.job)?.verdictTx).toBeNull()
    expect(store.getReveal(a.job)).toBeNull()
    expect(store.openJobs(SEPOLIA)).toHaveLength(1)
    expect(store.openJobs(TACHI)).toHaveLength(0)
  })
})
