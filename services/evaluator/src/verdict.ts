import { encodeFunctionData, type Hex } from 'viem'
import { JobState, encodeReason, escrowAbi, reasonCid, reasonHash, type ChainClient, type IpfsClient, type Signer } from '@nocap/shared'
import type { Store } from './store.js'
import type { Decision } from './types.js'
import { readJobState } from './watcher.js'

/**
 * §8.8. Returns the verdict tx hash, or null when the job was already settled (nothing recorded as ours).
 * 1. Re-read jobs(): not UnderEvaluation → store the new state (job leaves openJobs), purge the reveal,
 *    and send nothing.
 * 2. Upload reason.json; the returned CID must equal reasonCid(sha256(bytes)), else throw (nothing sent).
 * 3. complete/reject(jobId, reasonHash). If the tx fails and a re-read shows the job settled meanwhile
 *    (the other key won the race), that is also null, not an error.
 * 4. markDecided: verdict_tx + Completed/Rejected state + purge plaintext.
 * A jobs() read below UnderEvaluation is a lagging RPC node: readJobState throws, nothing is stored or purged.
 */
export async function sendVerdict(
  chain: ChainClient,
  escrow: Hex,
  signer: Signer,
  decision: Decision,
  ipfs: IpfsClient,
  store: Store,
): Promise<Hex | null> {
  const r = decision.reason
  if (r.chainId !== chain.chainId.toString() || r.escrow.toLowerCase() !== escrow.toLowerCase())
    throw new Error('decision is for a different chain or escrow')
  const jobId = BigInt(r.jobId)
  const key = { chainId: chain.chainId, escrow: escrow.toLowerCase() as Hex, jobId }

  const settled = async () => {
    const { state } = await readJobState(chain, escrow, jobId)
    if (state === JobState.UnderEvaluation) return false
    store.setState(key, state) // observed final state: the job leaves openJobs
    store.purgeReveal(key) // settled without (or without a recorded) verdict of ours: plaintext goes anyway
    return true
  }
  if (await settled()) return null

  const bytes = encodeReason(r)
  const hash = reasonHash(bytes)
  const cid = await ipfs.putRaw(bytes)
  if (cid !== reasonCid(hash)) throw new Error(`IPFS returned CID ${cid}, expected ${reasonCid(hash)}`)

  const data = encodeFunctionData({ abi: escrowAbi, functionName: decision.outcome, args: [jobId, hash] })
  let txHash: Hex
  try {
    txHash = (await chain.send(escrow, data, signer)).txHash
  } catch (e) {
    if (await settled()) return null
    throw e
  }
  // The tx succeeded, so the job is now in the verdict's final state; the server then refuses late reveals (409).
  store.markDecided(key, txHash, decision.outcome === 'complete' ? JobState.Completed : JobState.Rejected)
  return txHash
}
