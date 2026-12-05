import { hexToBytes, type Hex } from 'viem'
import { ciphertextHash, encryptDelivery, specHash } from '@nocap/shared'
import { UNDER_EVALUATION, type JobView, type Reveal, type RevealCheck } from '../types.js'

const isHexBytes = (v: unknown, n: number): v is Hex =>
  typeof v === 'string' && new RegExp(`^0x[0-9a-fA-F]{${n * 2}}$`).test(v)

/** §8.2. Pure code, never throws: any malformed input is `bad-input` (the reveal is discarded). */
export function checkReveal(job: JobView, reveal: Reveal): RevealCheck {
  const r = reveal as Partial<Record<keyof Reveal, unknown>> | null
  if (
    typeof r !== 'object' ||
    r === null ||
    typeof r.request !== 'string' ||
    typeof r.agentContext !== 'string' ||
    typeof r.deliverable !== 'string' ||
    !isHexBytes(r.ephPriv, 32) ||
    !isHexBytes(r.nonce, 24) ||
    !isHexBytes(job.buyerEncKey, 32) ||
    job.state !== UNDER_EVALUATION
  )
    return { ok: false, reason: 'bad-input' }

  if (specHash(r.request, r.agentContext).toLowerCase() !== job.specHash.toLowerCase())
    return { ok: false, reason: 'spec-hash-mismatch' }

  let hash: Hex
  try {
    hash = ciphertextHash(
      encryptDelivery({
        plaintext: r.deliverable,
        buyerPub: hexToBytes(job.buyerEncKey),
        ephPriv: hexToBytes(r.ephPriv),
        nonce: hexToBytes(r.nonce),
        chainId: job.chainId,
        escrow: job.escrow,
        jobId: job.jobId,
      }),
    )
  } catch {
    return { ok: false, reason: 'bad-input' }
  }
  if (hash.toLowerCase() !== job.ciphertextHash.toLowerCase()) return { ok: false, reason: 'ciphertext-mismatch' }
  return { ok: true }
}
