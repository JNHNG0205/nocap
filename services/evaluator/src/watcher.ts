import { decodeEventLog, decodeFunctionResult, encodeEventTopics, encodeFunctionData, type Hex } from 'viem'
import { escrowAbi, type ChainClient } from '@nocap/shared'
import type { Store } from './store.js'
import type { JobView } from './types.js'

/** Max blocks per getLogs request (Tachi's /tachi_evmLogs limit; also safe for public Sepolia RPCs). */
export const LOG_CHUNK = 2_000n

const TOPIC = encodeEventTopics({ abi: escrowAbi, eventName: 'EvaluationRequested' })[0] as Hex

/** Reads `getJob` (§5) and maps it to a JobView. The escrow is stored lowercase. */
export async function readJob(chain: ChainClient, escrow: Hex, jobId: bigint): Promise<JobView> {
  const data = encodeFunctionData({ abi: escrowAbi, functionName: 'getJob', args: [jobId] })
  const j = decodeFunctionResult({ abi: escrowAbi, functionName: 'getJob', data: await chain.call(escrow, data) })
  return {
    chainId: chain.chainId,
    escrow: escrow.toLowerCase() as Hex,
    jobId,
    buyerEncKey: j.buyerEncKey,
    specHash: j.specHash,
    ciphertextHash: j.ciphertextHash,
    deliveryCid: j.deliveryCid,
    assignedEvaluator: j.evaluator.toLowerCase() as Hex,
    evalDeadline: j.evalDeadline,
    finalDeadline: j.finalDeadline,
    state: j.state,
  }
}

/**
 * Scans EvaluationRequested from the stored cursor (or `startBlock` on first run) to the latest block, in
 * ranges of at most LOG_CHUNK blocks. Each new job is read with getJob and upserted; the cursor is saved
 * after every range, so a restart resumes where it stopped. Returns the number of jobs upserted.
 */
export async function pollChain(chain: ChainClient, store: Store, escrow: Hex, startBlock = 0n): Promise<number> {
  const latest = await chain.latestBlock()
  const cursor = store.getCursor(chain.chainId)
  const seen = new Set<string>()
  let n = 0
  for (let from = cursor === null ? startBlock : cursor + 1n; from <= latest; from += LOG_CHUNK) {
    const to = from + LOG_CHUNK - 1n < latest ? from + LOG_CHUNK - 1n : latest
    const logs = await chain.getLogs({ address: escrow, topics: [TOPIC], fromBlock: from, toBlock: to })
    const jobIds = new Set<bigint>()
    for (const l of logs) {
      const id = `${l.txHash}:${l.logIndex}`
      if (seen.has(id)) continue
      seen.add(id)
      const ev = decodeEventLog({ abi: escrowAbi, eventName: 'EvaluationRequested', topics: l.topics as [Hex, ...Hex[]], data: l.data })
      jobIds.add(ev.args.jobId)
    }
    for (const jobId of jobIds) {
      store.upsertJob(await readJob(chain, escrow, jobId))
      n++
    }
    store.setCursor(chain.chainId, to)
  }
  return n
}
