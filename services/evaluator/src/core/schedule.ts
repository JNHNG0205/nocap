import type { Hex } from '@nocap/shared'
import { UNDER_EVALUATION, type Action, type Availability, type JobView } from '../types.js'

const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase()

/** §8.3. Pure: no clock, `now` in seconds. */
export function nextAction(
  now: bigint,
  job: JobView & { availability: Availability; hasValidReveal: boolean },
  keys: { main: Hex; backup: Hex },
  marginSec: bigint,
  tickSec = 10n,
): Action {
  if (job.state !== UNDER_EVALUATION) return { kind: 'done' }
  const aEnd = job.evalDeadline - marginSec
  const bEnd = job.finalDeadline - marginSec
  let signer: 'main' | 'backup'
  let windowEnd: bigint
  if (now < aEnd) {
    if (same(job.assignedEvaluator, keys.main)) signer = 'main'
    else if (same(job.assignedEvaluator, keys.backup)) signer = 'backup'
    else return { kind: 'wait' }
    windowEnd = aEnd
  } else if (now <= job.evalDeadline) {
    // Escrow lets a non-assigned evaluator act only when block.timestamp > evalDeadline: Window B starts at +1.
    // (finalDeadline side: Escrow allows block.timestamp <= finalDeadline; bEnd = finalDeadline - margin is inside it.)
    return { kind: 'wait' }
  } else if (now < bEnd) {
    signer = same(job.assignedEvaluator, keys.main) ? 'backup' : 'main'
    windowEnd = bEnd
  } else {
    return { kind: 'done' }
  }
  if (job.availability === 'bad') return { kind: 'reject', code: 'UNAVAILABLE', signer }
  if (job.hasValidReveal && job.availability === 'ok') return { kind: 'evaluate', signer }
  if (now >= windowEnd - tickSec) {
    return job.hasValidReveal
      ? { kind: 'reject', code: 'UNAVAILABLE', signer }
      : { kind: 'reject', code: 'NO_VALID_REVEAL', signer }
  }
  return { kind: 'wait' }
}
