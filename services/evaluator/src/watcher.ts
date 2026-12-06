import { decodeEventLog, decodeFunctionResult, encodeEventTopics, encodeFunctionData, pad, toHex, type Hex } from 'viem'
import { escrowAbi, evaluatorRegistryAbi, type ChainClient, type Log, type Signer } from '@nocap/shared'
import type { Store } from './store.js'
import { JobLogNotFoundError, JobUnreadableError } from './errors.js'
import { UNDER_EVALUATION, type JobView } from './types.js'

/** Max blocks per getLogs request (Tachi's /tachi_evmLogs limit; also safe for public Sepolia RPCs). */
export const LOG_CHUNK = 2_000n

/**
 * Blocks below the reported head that a scan leaves for a later tick. Sepolia's public RPC load-balances over nodes
 * 1–3 blocks apart, so the node answering getLogs may not have the head block yet: it then errors ("block range
 * extends beyond current head block") or returns [] for it, and the cursor would pass an unseen event. Tachi's
 * /tachi_evmLogs also returns [] (scanned_to = to_height) for heights past its head. 3 blocks is ~36 s on Sepolia
 * (12 s blocks) and ~15 s on Tachi (~5 s blocks; instant finality, so there it only covers node or indexer lag):
 * well inside Window A (evalWindow 600 s − margin), and the seller retries its reveal until we have the job.
 */
export const CONFIRMATIONS = 3n

const topic0 = (eventName: 'EvaluationRequested' | 'JobFunded' | 'JobSubmitted') =>
  encodeEventTopics({ abi: escrowAbi, eventName })[0] as Hex
const TOPIC = topic0('EvaluationRequested')

export type JobChainState = Pick<JobView, 'specHash' | 'ciphertextHash' | 'evalDeadline' | 'finalDeadline' | 'state'> & {
  evaluator: Hex
}

/**
 * Escrow.sol `jobs(jobId)` (flat public getter). The evaluator address is lowercased. Only called for jobs whose
 * EvaluationRequested we have seen, so a state below UnderEvaluation means the RPC node that answered is behind
 * that block (load-balanced RPC): throws a plain, transient Error so the caller stores nothing and retries.
 */
export async function readJobState(chain: ChainClient, escrow: Hex, jobId: bigint): Promise<JobChainState> {
  const data = encodeFunctionData({ abi: escrowAbi, functionName: 'jobs', args: [jobId] })
  const r = decodeFunctionResult({ abi: escrowAbi, functionName: 'jobs', data: await chain.call(escrow, data) })
  if (r[10] < UNDER_EVALUATION)
    throw new Error(`${chain.name}: jobs(${jobId}) reads state ${r[10]}, before UnderEvaluation: the RPC node is behind, retrying`)
  return {
    evaluator: r[2].toLowerCase() as Hex,
    specHash: r[4],
    ciphertextHash: r[5],
    evalDeadline: r[8],
    finalDeadline: r[9],
    state: r[10],
  }
}

/**
 * Latest `eventName` log for jobId at or below `fromBlock`, scanning backwards in ranges of at most LOG_CHUNK
 * blocks with topics [topic0, jobId], down to `floor` (the configured start block). Throws JobLogNotFoundError if none is found.
 */
export async function findJobLog(
  chain: ChainClient,
  escrow: Hex,
  eventName: 'JobFunded' | 'JobSubmitted',
  jobId: bigint,
  fromBlock: bigint,
  floor: bigint,
): Promise<Log> {
  const topics = [topic0(eventName), pad(toHex(jobId))]
  for (let to = fromBlock; to >= floor; to -= LOG_CHUNK) {
    const from = to - LOG_CHUNK + 1n > floor ? to - LOG_CHUNK + 1n : floor
    const logs = await chain.getLogs({ address: escrow, topics, fromBlock: from, toBlock: to })
    if (logs.length) return logs[logs.length - 1]
  }
  throw new JobLogNotFoundError(`${eventName} for job ${jobId} not found in blocks ${floor}..${fromBlock}`)
}

/**
 * Builds the JobView from role A's Escrow: state from `jobs()`, buyerEncKey from JobFunded and deliveryCid from
 * JobSubmitted (both only in logs), found backwards from `atBlock` (the EvaluationRequested block) down to `floor`.
 * The JobSubmitted ciphertextHash must equal the stored one. The escrow is stored lowercase.
 */
export async function readJob(chain: ChainClient, escrow: Hex, jobId: bigint, atBlock: bigint, floor: bigint): Promise<JobView> {
  const s = await readJobState(chain, escrow, jobId)
  const subLog = await findJobLog(chain, escrow, 'JobSubmitted', jobId, atBlock, floor)
  const sub = decodeEventLog({ abi: escrowAbi, eventName: 'JobSubmitted', topics: subLog.topics as [Hex, ...Hex[]], data: subLog.data })
  if (sub.args.ciphertextHash !== s.ciphertextHash)
    throw new JobUnreadableError(`job ${jobId}: JobSubmitted ciphertextHash ${sub.args.ciphertextHash} != stored ${s.ciphertextHash}`)
  const fundLog = await findJobLog(chain, escrow, 'JobFunded', jobId, subLog.blockNumber, floor)
  const fund = decodeEventLog({ abi: escrowAbi, eventName: 'JobFunded', topics: fundLog.topics as [Hex, ...Hex[]], data: fundLog.data })
  return {
    chainId: chain.chainId,
    escrow: escrow.toLowerCase() as Hex,
    jobId,
    buyerEncKey: fund.args.buyerEncKey,
    specHash: s.specHash,
    ciphertextHash: s.ciphertextHash,
    deliveryCid: sub.args.deliveryCid,
    assignedEvaluator: s.evaluator,
    evalDeadline: s.evalDeadline,
    finalDeadline: s.finalDeadline,
    state: s.state,
  }
}

/**
 * Startup check: both keys' addresses on this chain against `escrow.registry().isApproved`. Neither approved →
 * throws (the chain must not start: every verdict would revert NotEvaluator). One approved → a loud warning.
 */
export async function checkKeysApproved(
  chain: ChainClient,
  escrow: Hex,
  keys: { main: Signer; backup: Signer },
  log: (msg: string) => void,
): Promise<void> {
  const registry = decodeFunctionResult({ abi: escrowAbi, functionName: 'registry',
    data: await chain.call(escrow, encodeFunctionData({ abi: escrowAbi, functionName: 'registry' })) })
  const unapproved: string[] = []
  for (const k of ['main', 'backup'] as const) {
    const addr = chain.addressOf(keys[k])
    const data = encodeFunctionData({ abi: evaluatorRegistryAbi, functionName: 'isApproved', args: [addr] })
    if (!decodeFunctionResult({ abi: evaluatorRegistryAbi, functionName: 'isApproved', data: await chain.call(registry, data) }))
      unapproved.push(`${k} ${addr}`)
  }
  if (unapproved.length === 2)
    throw new Error(`${chain.name}: neither evaluator key is approved in EvaluatorRegistry ${registry} (${unapproved.join(', ')})`)
  if (unapproved.length === 1)
    log(`WARNING ${chain.name}: evaluator key ${unapproved[0]} is not approved in EvaluatorRegistry ${registry}; its window's verdicts will revert`)
}

/**
 * Scans EvaluationRequested from the stored cursor (or `startBlock` on first run) to the latest block minus
 * CONFIRMATIONS, in ranges of at most LOG_CHUNK blocks. Each new job is read with readJob and upserted; the cursor is saved
 * after every range, so a restart resumes where it stopped. A definitively unreadable job (JobUnreadableError:
 * a log not found down to the floor, or a ciphertextHash mismatch) is logged with its jobId and skipped, so one bad
 * job can't stall the cursor. Any other error (RPC, network) propagates: the cursor stays and the range is retried.
 * Returns the number of jobs upserted.
 */
export async function pollChain(
  chain: ChainClient,
  store: Store,
  escrow: Hex,
  startBlock = 0n,
  log: (msg: string) => void = console.error,
): Promise<number> {
  const latest = (await chain.latestBlock()) - CONFIRMATIONS
  const cursor = store.getCursor(chain.chainId)
  const seen = new Set<string>()
  let n = 0
  for (let from = cursor === null ? startBlock : cursor + 1n; from <= latest; from += LOG_CHUNK) {
    const to = from + LOG_CHUNK - 1n < latest ? from + LOG_CHUNK - 1n : latest
    const logs = await chain.getLogs({ address: escrow, topics: [TOPIC], fromBlock: from, toBlock: to })
    const jobs = new Map<bigint, bigint>() // jobId → EvaluationRequested block
    for (const l of logs) {
      const id = `${l.txHash}:${l.logIndex}`
      if (seen.has(id)) continue
      seen.add(id)
      const ev = decodeEventLog({ abi: escrowAbi, eventName: 'EvaluationRequested', topics: l.topics as [Hex, ...Hex[]], data: l.data })
      jobs.set(ev.args.jobId, l.blockNumber)
    }
    for (const [jobId, blockNumber] of jobs) {
      let job: JobView
      try {
        job = await readJob(chain, escrow, jobId, blockNumber, startBlock)
      } catch (e) {
        if (!(e instanceof JobUnreadableError)) throw e
        log(`${chain.name}: job ${jobId} skipped, cannot read it (${e.message})`)
        continue
      }
      store.upsertJob(job)
      n++
    }
    store.setCursor(chain.chainId, to)
  }
  return n
}
