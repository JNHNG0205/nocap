import type { Hex, ReasonDoc } from '@nocap/shared'
import type { Decision, JobView, Judge, RejectCode, Reveal } from '../types.js'
import { checkReveal } from './integrity.js'
import { checkFormat } from './format.js'

type Base = { job: JobView; evaluator: Hex; codeRef: string }

function doc(b: Base, rejectCode: RejectCode | null, checks: Omit<ReasonDoc['checks'], 'availability'>, availOk = true): Decision {
  const { job } = b
  return {
    outcome: rejectCode === null ? 'complete' : 'reject',
    reason: {
      version: 'nocap-reason-v1',
      chainId: job.chainId.toString(),
      escrow: job.escrow,
      jobId: job.jobId.toString(),
      evaluator: b.evaluator,
      code: b.codeRef,
      verdict: rejectCode === null ? 'complete' : 'reject',
      rejectCode,
      checks: { availability: { ok: availOk, cid: job.deliveryCid, ciphertextHash: job.ciphertextHash }, ...checks },
    },
  }
}

/** A reject where no reveal-based check ran (§8.3: NO_VALID_REVEAL / UNAVAILABLE). */
export function rejectDecision(rejectCode: RejectCode, input: Base): Decision {
  return doc(input, rejectCode, { integrity: null, format: null, relevance: null }, rejectCode !== 'UNAVAILABLE')
}

/**
 * §8.4. Caller passes a stored (already valid) reveal with availability ok.
 * An invalid reveal throws: a junk reveal never produces a verdict.
 * LlmUnavailableError from the judge propagates: an outage never produces a verdict.
 */
export async function evaluate(input: Base & { reveal: Reveal }, judge: Judge): Promise<Decision> {
  const { job, reveal } = input
  const integ = checkReveal(job, reveal)
  if (!integ.ok) throw new Error(`evaluate called with an invalid reveal: ${integ.reason}`)
  const integrity = { ok: true, specHash: job.specHash, ciphertextHash: job.ciphertextHash }

  const fmt = checkFormat(reveal.agentContext, reveal.deliverable)
  if (!fmt.ok) return doc(input, 'FORMAT', { integrity, format: { ok: false, errors: fmt.errors }, relevance: null })
  const format = { ok: true, errors: [] }

  const j = await judge(reveal.request, reveal.deliverable)
  const relevance = { verdict: j.verdict, reason: j.reason, model: j.model, promptVersion: j.promptVersion, raw: j.raw }
  const code: RejectCode | null = j.verdict === 'pass' ? null : j.verdict === 'fail' ? 'RELEVANCE_FAIL' : 'RELEVANCE_UNSURE'
  return doc(input, code, { integrity, format, relevance })
}
