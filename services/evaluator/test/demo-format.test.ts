// Proposal 2026-12-05-delivery-format: a delivery built by role A's demo code (contracts/tachi/delivery.ts)
// must pass the evaluator's integrity check byte for byte (TRD 4.1, 4.2).
import { describe, expect, it } from 'vitest'
import { x25519 } from '@noble/curves/ed25519.js'
import { bytesToHex, type Hex } from 'viem'
import { checkReveal } from '../src/core/integrity.js'
import { UNDER_EVALUATION, type JobView } from '../src/types.js'
import { makeDelivery, specHashOf } from '../../../contracts/tachi/delivery.js'

const escrow: Hex = '0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC'
const request = 'Forecast for Singapore on 2026-12-06'
const agentContext = JSON.stringify({ capabilities: ['weather'], outputSchema: { required: ['tempC'] } })

async function demoJob(jobId: bigint) {
  const buyerPub = x25519.getPublicKey(x25519.utils.randomSecretKey())
  const d = await makeDelivery({ location: 'Singapore', tempC: 31 }, buyerPub, { chainId: 11155111n, escrow, jobId })
  const job: JobView = {
    chainId: 11155111n, escrow, jobId, buyerEncKey: bytesToHex(buyerPub), specHash: specHashOf(request, agentContext),
    ciphertextHash: d.ciphertextHash, deliveryCid: d.cid, assignedEvaluator: escrow,
    evalDeadline: 0n, finalDeadline: 0n, state: UNDER_EVALUATION,
  }
  const reveal = { request, agentContext, deliverable: d.reveal.plaintext, ephPriv: bytesToHex(d.reveal.ephPriv), nonce: bytesToHex(d.reveal.nonce) }
  return { job, reveal }
}

describe('demo delivery format matches the evaluator', () => {
  it('a demo delivery passes checkReveal', async () => {
    const { job, reveal } = await demoJob(7n)
    expect(checkReveal(job, reveal)).toEqual({ ok: true })
  })

  it('the same delivery replayed for another job fails (AAD binds jobId)', async () => {
    const { job, reveal } = await demoJob(7n)
    expect(checkReveal({ ...job, jobId: 9n }, reveal)).toEqual({ ok: false, reason: 'ciphertext-mismatch' })
  })
})
