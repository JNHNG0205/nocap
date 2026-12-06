import { describe, expect, test } from 'vitest'
import { encodeEventTopics, pad, toHex, type Hex } from 'viem'
import { JobState, escrowAbi, type LogFilter } from '@nocap/shared'
import { checkKeysApproved, findJobLog, pollChain, readJob, readJobState } from '../src/watcher.js'
import { openStore } from '../src/store.js'
import { JobLogNotFoundError } from '../src/errors.js'
import { makeJob } from './fixture.js'
import { FakeChain } from './helpers/fake-chain.js'

const ESCROW = makeJob().job.escrow
const SUBMITTED = encodeEventTopics({ abi: escrowAbi, eventName: 'JobSubmitted' })[0] as Hex
const FUNDED = encodeEventTopics({ abi: escrowAbi, eventName: 'JobFunded' })[0] as Hex

function setup() {
  const chain = new FakeChain({ chainId: 11155111n, escrow: ESCROW })
  const { job } = makeJob()
  chain.block = 99n
  chain.fund(job) // block 100
  chain.fund({ ...job, jobId: 8n, buyerEncKey: '0xdead' }, 0n) // another job in the same block
  chain.submit(job, 2_000n) // block 2100
  chain.requestEvaluation(job, 2_500n) // block 4600
  return { chain, job }
}

describe('watcher reads role A Escrow (jobs() + logs)', () => {
  test('readJobState decodes the flat jobs() tuple', async () => {
    const { chain, job } = setup()
    expect(await readJobState(chain, ESCROW, job.jobId)).toEqual({
      evaluator: job.assignedEvaluator, specHash: job.specHash, ciphertextHash: job.ciphertextHash,
      evalDeadline: job.evalDeadline, finalDeadline: job.finalDeadline, state: JobState.UnderEvaluation,
    })
  })

  test('findJobLog scans back in ≤2000-block chunks with [topic0, jobId] down to the floor', async () => {
    const { chain, job } = setup()
    const log = await findJobLog(chain, ESCROW, 'JobSubmitted', job.jobId, 4_600n, 50n)
    expect(log.blockNumber).toBe(2_100n)
    expect(chain.logQueries).toEqual([
      { fromBlock: 2_601n, toBlock: 4_600n, topics: [SUBMITTED, pad(toHex(job.jobId))] },
      { fromBlock: 601n, toBlock: 2_600n, topics: [SUBMITTED, pad(toHex(job.jobId))] },
    ])
  })

  test('findJobLog throws when the log is below the floor', async () => {
    const { chain, job } = setup()
    await expect(findJobLog(chain, ESCROW, 'JobFunded', job.jobId, 4_600n, 101n)).rejects.toThrow(/JobFunded.*not found/)
    expect(chain.logQueries.map((q) => [q.fromBlock, q.toBlock])).toEqual([[2_601n, 4_600n], [601n, 2_600n], [101n, 600n]])
    await expect(findJobLog(chain, ESCROW, 'JobFunded', job.jobId, 4_600n, 101n)).rejects.toBeInstanceOf(JobLogNotFoundError)
  })

  test('readJob: state from jobs(), buyerEncKey from JobFunded, deliveryCid from JobSubmitted', async () => {
    const { chain, job } = setup()
    expect(await readJob(chain, ESCROW, job.jobId, 4_600n, 0n)).toEqual(job)
  })

  test('readJob throws if the JobSubmitted ciphertextHash differs from the stored one', async () => {
    const chain = new FakeChain({ chainId: 11155111n, escrow: ESCROW })
    const { job } = makeJob()
    chain.fund(job)
    chain.submit(job, 1n, ('0x' + 'ee'.repeat(32)) as Hex)
    chain.requestEvaluation(job)
    await expect(readJob(chain, ESCROW, job.jobId, chain.block, 0n)).rejects.toThrow(/ciphertextHash/)
  })
})

describe('pollChain: a definitively unreadable job is skipped; a transient error is retried', () => {
  const key = (chain: FakeChain, id: bigint) => ({ chainId: chain.chainId, escrow: ESCROW.toLowerCase() as Hex, jobId: id })
  const twoJobs = () => {
    const chain = new FakeChain({ chainId: 11155111n, escrow: ESCROW })
    const { job } = makeJob()
    return { chain, bad: { ...job, jobId: 1n }, good: { ...job, jobId: 2n }, store: openStore(':memory:'), logs: [] as string[] }
  }

  test('ciphertextHash mismatch → job skipped and logged, good job stored, cursor advances', async () => {
    const { chain, bad, good, store, logs } = twoJobs()
    chain.fund(bad)
    chain.submit(bad, 1n, ('0x' + 'ee'.repeat(32)) as Hex) // log ciphertextHash != stored
    chain.requestEvaluation(bad)
    chain.requestEvaluation(good)
    expect(await pollChain(chain, store, ESCROW, 0n, (m) => logs.push(m))).toBe(1)
    expect(store.getJob(key(chain, 2n))).not.toBeNull()
    expect(store.getJob(key(chain, 1n))).toBeNull()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/job 1 .*skipped.*ciphertextHash/)
    expect(store.getCursor(chain.chainId)).toBe(chain.block)
  })

  test('JobFunded not found down to the floor → job skipped, good job stored, cursor advances', async () => {
    const { chain, bad, good, store, logs } = twoJobs()
    chain.requestEvaluation(bad)
    chain.logs = chain.logs.filter((l) => !(l.topics[0] === FUNDED && l.topics[1] === pad(toHex(1n)))) // its JobFunded is gone
    chain.requestEvaluation(good)
    expect(await pollChain(chain, store, ESCROW, 0n, (m) => logs.push(m))).toBe(1)
    expect(store.getJob(key(chain, 2n))).not.toBeNull()
    expect(store.getJob(key(chain, 1n))).toBeNull()
    expect(logs[0]).toMatch(/job 1 .*skipped.*JobFunded.*not found/)
    expect(store.getCursor(chain.chainId)).toBe(chain.block)
  })

  test('transient RPC error in readJob → throws, cursor unchanged; next tick stores the job', async () => {
    const { chain, good, store, logs } = twoJobs()
    chain.requestEvaluation(good)
    const call = chain.call.bind(chain)
    chain.call = async () => { throw new Error('fetch failed: ECONNRESET') }
    await expect(pollChain(chain, store, ESCROW, 0n, (m) => logs.push(m))).rejects.toThrow(/ECONNRESET/)
    expect(store.getCursor(chain.chainId)).toBeNull()
    expect(store.getJob(key(chain, 2n))).toBeNull()
    expect(logs).toEqual([])

    chain.call = call
    expect(await pollChain(chain, store, ESCROW, 0n, (m) => logs.push(m))).toBe(1)
    expect(store.getJob(key(chain, 2n))).not.toBeNull()
    expect(store.getCursor(chain.chainId)).toBe(chain.block)
  })
})

/**
 * Sepolia's public RPC load-balances over nodes 1–3 blocks apart, so latestBlock and getLogs can hit different
 * nodes. Above its own head, the node answering getLogs throws ('error': publicnode's "block range extends beyond
 * current head block") or returns nothing ('empty': what Tachi's /tachi_evmLogs does past its head).
 */
class LaggingChain extends FakeChain {
  logsLag = 1n
  mode: 'empty' | 'error' = 'empty'
  override async getLogs(f: LogFilter) {
    const logsHead = (await this.latestBlock()) - this.logsLag
    if (f.toBlock > logsHead && this.mode === 'error')
      throw new Error(`block range extends beyond current head block: requested ${f.toBlock}, head ${logsHead}`)
    return (await super.getLogs(f)).filter((l) => l.blockNumber <= logsHead)
  }
}

describe('pollChain on a load-balanced RPC (Sepolia job 4)', () => {
  const k = (id: bigint) => ({ chainId: 11155111n, escrow: ESCROW.toLowerCase() as Hex, jobId: id })
  const lagging = (mode: 'empty' | 'error') => {
    const chain = new LaggingChain({ chainId: 11155111n, escrow: ESCROW })
    chain.mode = mode
    const { job } = makeJob()
    chain.block = 99n
    chain.requestEvaluation(job) // block 100
    chain.emptyBlocksOnTop = 0n // the head is the EvaluationRequested block
    return { chain, job, store: openStore(':memory:') }
  }

  test('getLogs node one block behind returns [] for the head block → the cursor stays below it; the job is found later', async () => {
    const { chain, job, store } = lagging('empty')
    expect(await pollChain(chain, store, ESCROW)).toBe(0)
    expect(store.getCursor(chain.chainId)!).toBeLessThan(100n)
    chain.emptyBlocksOnTop = 5n // the chain moves on; the getLogs node is still one block behind
    expect(await pollChain(chain, store, ESCROW)).toBe(1)
    expect(store.getJob(k(job.jobId))?.state).toBe(JobState.UnderEvaluation)
  })

  test('getLogs node behind the head throws "beyond current head" → not hit: only confirmed blocks are scanned', async () => {
    const { chain, job, store } = lagging('error')
    expect(await pollChain(chain, store, ESCROW)).toBe(0)
    chain.emptyBlocksOnTop = 5n
    expect(await pollChain(chain, store, ESCROW)).toBe(1)
    expect(store.getJob(k(job.jobId))?.state).toBe(JobState.UnderEvaluation)
  })

  test('jobs() answered by a node behind the EvaluationRequested block → retried, never stored as Submitted', async () => {
    const chain = new FakeChain({ chainId: 11155111n, escrow: ESCROW })
    const { job } = makeJob()
    chain.requestEvaluation(job)
    chain.emptyBlocksOnTop = 5n
    const store = openStore(':memory:')
    chain.setState(job.jobId, JobState.Submitted) // that node hasn't executed requestEvaluation yet
    await expect(pollChain(chain, store, ESCROW)).rejects.toThrow(/behind/)
    expect(store.getJob(k(job.jobId))).toBeNull()
    expect(store.getCursor(chain.chainId)).toBeNull()
    chain.setState(job.jobId, JobState.UnderEvaluation)
    expect(await pollChain(chain, store, ESCROW)).toBe(1)
    expect(store.openJobs(chain.chainId).map((j) => j.jobId)).toEqual([job.jobId])
  })
})

describe('checkKeysApproved (I3: EvaluatorRegistry via escrow.registry())', () => {
  const MAIN = { privateKey: ('0x' + 'a1'.repeat(32)) as Hex }
  const BACKUP = { privateKey: ('0x' + 'b2'.repeat(32)) as Hex }
  const run = (approved: Hex[]) => {
    const chain = new FakeChain({ chainId: 11155111n, escrow: ESCROW })
    chain.approved = new Set(approved.map((a) => a.toLowerCase() as Hex))
    const logs: string[] = []
    const p = checkKeysApproved(chain, ESCROW, { main: MAIN, backup: BACKUP }, (m) => logs.push(m))
    return { chain, logs, p }
  }

  test('both approved → resolves, no warning', async () => {
    const c = new FakeChain({ chainId: 1n, escrow: ESCROW })
    const { logs, p } = run([c.addressOf(MAIN), c.addressOf(BACKUP)])
    await expect(p).resolves.toBeUndefined()
    expect(logs).toEqual([])
  })

  test('one approved → loud warning naming the unapproved key', async () => {
    const c = new FakeChain({ chainId: 1n, escrow: ESCROW })
    const { logs, p } = run([c.addressOf(MAIN)])
    await expect(p).resolves.toBeUndefined()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/WARNING.*backup.*not approved/)
    expect(logs[0]).toContain(c.addressOf(BACKUP))
  })

  test('neither approved → throws a clear error', async () => {
    const { p } = run([])
    await expect(p).rejects.toThrow(/neither evaluator key is approved.*registry/i)
  })
})
