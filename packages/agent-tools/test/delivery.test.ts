import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { hexToBytes, keccak256, type Address, type Hex } from 'viem'
import { generateEncryptionKeyPair, openDelivery, revealCiphertextHash, sealDelivery, type JobRef } from '../src/delivery.js'

// C's frozen vectors (docs/role-c-technical.md §3.1): D's side must reproduce them byte for byte.
type Vector = { plaintext: string; buyerPriv: Hex; buyerPub: Hex; ephPriv: Hex; nonce: Hex; chainId: string; escrow: Address; jobId: string; blob: Hex; ciphertextHash: Hex }
const vectors: Vector[] = JSON.parse(readFileSync(new URL('../../shared/test/vectors/delivery-v1.json', import.meta.url), 'utf8'))

test("reveal recomputes C's ciphertextHash and the buyer opens C's blob, for every vector", () => {
  assert.ok(vectors.length > 0)
  for (const v of vectors) {
    const ref: JobRef = { chainId: Number(v.chainId), escrow: v.escrow, jobId: BigInt(v.jobId) }
    const reveal = { ...ref, request: '', agentContext: '', deliverable: v.plaintext, ephPriv: v.ephPriv, nonce: v.nonce }
    assert.equal(revealCiphertextHash(reveal, v.buyerPub), v.ciphertextHash)
    assert.equal(openDelivery(hexToBytes(v.blob), v.buyerPriv, ref), v.plaintext)
  }
})

test('sealDelivery: fresh ephemeral key per delivery, and the reveal reproduces the hash', () => {
  const buyer = generateEncryptionKeyPair()
  const ref: JobRef = { chainId: 11155111, escrow: '0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC', jobId: 3n }
  const a = sealDelivery('{"tMax":17.2}', buyer.publicKey, ref)
  const b = sealDelivery('{"tMax":17.2}', buyer.publicKey, ref)
  assert.notEqual(a.ephPriv, b.ephPriv)
  assert.equal(a.ciphertextHash, keccak256(a.blob))
  const reveal = { ...ref, request: '', agentContext: '', deliverable: '{"tMax":17.2}', ephPriv: a.ephPriv, nonce: a.nonce }
  assert.equal(revealCiphertextHash(reveal, buyer.publicKey), a.ciphertextHash)
  assert.notEqual(revealCiphertextHash({ ...reveal, jobId: 4n }, buyer.publicKey), a.ciphertextHash)
  assert.equal(openDelivery(a.blob, buyer.secretKey, ref), '{"tMax":17.2}')
})
