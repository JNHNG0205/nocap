// ANVIL ONLY. A stand-in for C's evaluator (services/evaluator) so D can run the scenarios locally.
// It runs TRD 5.2 step 1 (integrity) with the shared format, and only a minimal step 2: the
// deliverable must be JSON with the top-level keys the seller's outputSchema requires.
// No LLM, no full JSON Schema validation, no IPFS reason. Never used on Sepolia or Tachi.
import { keccak256, stringToHex, type Hex } from 'viem'
import { readBuyerEncKey, readJob, type ToolContext } from '@nocap/agent-tools'
import { computeSpecHash, reencryptForVerification, type DisputeReveal } from '@nocap/shared/delivery'
import { escrowAbi, JobState } from '@nocap/shared/escrow'

export function createStandinEvaluator(ctx: ToolContext, log: (m: string) => void = console.log) {
  return async function evaluate(reveal: DisputeReveal) {
    const job = await readJob(ctx, reveal.jobId)
    if (job.state !== JobState.UnderEvaluation) return
    const ref = { chainId: ctx.addresses.chainId, escrow: ctx.addresses.escrow, jobId: reveal.jobId }
    let pass = true
    let why = 'integrity and required output keys ok'
    if (computeSpecHash(reveal.request, reveal.agentContext) !== job.specHash) [pass, why] = [false, 'specHash mismatch']
    else if (reencryptForVerification(reveal, await readBuyerEncKey(ctx, job), ref).ciphertextHash !== job.ciphertextHash) [pass, why] = [false, 'ciphertextHash mismatch']
    else {
      const required: string[] = JSON.parse(reveal.agentContext).outputSchema?.required ?? []
      let out: Record<string, unknown> | null = null
      try {
        out = JSON.parse(reveal.deliverable)
      } catch {}
      const missing = out && typeof out === 'object' ? required.filter((k) => !(k in out!)) : required
      if (!out || missing.length) [pass, why] = [false, `format: missing ${missing.join(', ') || 'JSON object'}`]
    }
    const reasonHash: Hex = keccak256(stringToHex(JSON.stringify({ evaluator: 'anvil-standin', jobId: reveal.jobId.toString(), pass, why })))
    const hash = await ctx.wallet.writeContract({
      address: ctx.addresses.escrow,
      abi: escrowAbi,
      functionName: pass ? 'complete' : 'reject',
      args: [reveal.jobId, reasonHash],
    })
    const r = await ctx.client.waitForTransactionReceipt({ hash })
    if (r.status !== 'success') throw new Error(`stand-in verdict reverted: ${hash}`)
    log(`[evaluator-standin] job ${reveal.jobId}: ${pass ? 'complete' : 'reject'} (${why})`)
  }
}
