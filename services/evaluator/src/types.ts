import { JobState, type Hex, type ReasonDoc, type RejectCode } from '@nocap/shared'

export type { RejectCode }

// §8.1 shared types.
export type JobKey = { chainId: bigint; escrow: Hex; jobId: bigint }
export type JobView = JobKey & {
  buyerEncKey: Hex
  specHash: Hex
  ciphertextHash: Hex
  deliveryCid: string
  assignedEvaluator: Hex
  evalDeadline: bigint
  finalDeadline: bigint
  state: number
}
export type Reveal = { request: string; agentContext: string; deliverable: string; ephPriv: Hex; nonce: Hex }
export type RevealCheck = { ok: true } | { ok: false; reason: 'bad-input' | 'spec-hash-mismatch' | 'ciphertext-mismatch' }
export type FormatError = { instancePath: string; keyword: string; message: string }
export type FormatCheck = { ok: true } | { ok: false; errors: FormatError[] }
export type JudgeResult = { verdict: 'pass' | 'fail' | 'unsure'; reason: string; raw: string; model: string; promptVersion: Hex }
/** Throws LlmUnavailableError on outage. */
export type Judge = (request: string, deliverable: string) => Promise<JudgeResult>
export type Decision = { outcome: 'complete' | 'reject'; reason: ReasonDoc }
export type Action =
  | { kind: 'done' }
  | { kind: 'wait' }
  | { kind: 'evaluate'; signer: 'main' | 'backup' }
  | { kind: 'reject'; code: 'NO_VALID_REVEAL' | 'UNAVAILABLE'; signer: 'main' | 'backup' }
export type Availability = 'pending' | 'ok' | 'bad'

/** Escrow.sol `State.UnderEvaluation` (3). */
export const UNDER_EVALUATION = JobState.UnderEvaluation
