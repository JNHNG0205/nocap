import { getAddress } from 'viem'
import type { Hex, ReasonDoc } from '@nocap/shared'
import type { Availability, Decision, JobView, Judge, JudgeResult, RejectCode, Reveal } from '../types.js'
import { checkReveal } from './integrity.js'
import { checkFormat } from './format.js'

type Base = { job: JobView; evaluator: Hex; codeRef: string }

function doc(b: Base, rejectCode: RejectCode | null, checks: Omit<ReasonDoc['checks'], 'availability'>, availOk: boolean): Decision {
  const { job } = b
  return {
    outcome: rejectCode === null ? 'complete' : 'reject',
    reason: {
      version: 'nocap-reason-v1',
      chainId: job.chainId.toString(),
      escrow: getAddress(job.escrow), // checksummed; the store keeps lowercase
      jobId: job.jobId.toString(),
      evaluator: b.evaluator,
      code: b.codeRef,
      verdict: rejectCode === null ? 'complete' : 'reject',
      rejectCode,
      checks: { availability: { ok: availOk, cid: job.deliveryCid, ciphertextHash: job.ciphertextHash }, ...checks },
    },
  }
}

/**
 * A reject where no reveal-based check ran (§8.3: NO_VALID_REVEAL / UNAVAILABLE).
 * availability.ok is true only if availability was actually verified 'ok'; pending or bad → false.
 */
export function rejectDecision(rejectCode: RejectCode, input: Base & { availability: Availability }): Decision {
  return doc(input, rejectCode, { integrity: null, format: null, relevance: null }, input.availability === 'ok')
}

/**
 * §8.4. Only called once availability is 'ok' (§8.3), which is why reason.json records availability.ok: true.
 * Caller passes a stored (already valid) reveal.
 * An invalid reveal throws: a junk reveal never produces a verdict.
 * LlmUnavailableError from the judge propagates: an outage never produces a verdict.
 */
export async function evaluate(input: Base & { reveal: Reveal }, judge: Judge): Promise<Decision> {
  const { job, reveal } = input
  const integ = checkReveal(job, reveal)
  if (!integ.ok) throw new Error(`evaluate called with an invalid reveal: ${integ.reason}`)
  const integrity = { ok: true, specHash: job.specHash, ciphertextHash: job.ciphertextHash }

  const fmt = checkFormat(reveal.agentContext, reveal.deliverable)
  if (!fmt.ok) return doc(input, 'FORMAT', { integrity, format: { ok: false, errors: fmt.errors }, relevance: null }, true)
  const format = { ok: true, errors: [] }

  const j = await judge(reveal.request, reveal.deliverable)
  // Anything other than pass/fail (including an unexpected value) is recorded and treated as unsure.
  const verdict: JudgeResult['verdict'] = j.verdict === 'pass' || j.verdict === 'fail' ? j.verdict : 'unsure'
  const relevance = { verdict, reason: j.reason, model: j.model, promptVersion: j.promptVersion, raw: j.raw }
  const code: RejectCode | null = verdict === 'pass' ? null : verdict === 'fail' ? 'RELEVANCE_FAIL' : 'RELEVANCE_UNSURE'
  return doc(input, code, { integrity, format, relevance }, true)
}
