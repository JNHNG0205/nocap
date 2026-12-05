import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { bytesToHex, hexToBytes, type Address, type Hex } from 'viem'
import {
  computeSpecHash,
  decryptDelivery,
  deliveryAad,
  encryptDelivery,
  generateEncryptionKeyPair,
  reencryptForVerification,
  type DisputeReveal,
  type JobRef,
} from '../src/delivery/index.js'

const ref: JobRef = { chainId: 11155111, escrow: '0x1111111111111111111111111111111111111111', jobId: 7n }
const request = '{"city":"Lisbon","days":1}'
const agentContext = '{"capabilities":["weather.forecast"]}'
const deliverable = '{"tMax":17.2,"unit":"°C"}'

function sellerDelivers() {
  const buyer = generateEncryptionKeyPair()
  const out = encryptDelivery(deliverable, buyer.publicKey, ref)
  const reveal: DisputeReveal = { jobId: ref.jobId, request, agentContext, deliverable, ephSk: out.ephSk, nonce: out.nonce }
  return { buyer, out, reveal }
}

test('round trip: buyer decrypts what the seller encrypted', () => {
  const { buyer, out } = sellerDelivers()
  assert.equal(decryptDelivery(out.blob, buyer.secretKey, ref), deliverable)
  assert.equal(out.blob[0], 0x01)
})

test('re-encryption from the reveal reproduces ciphertextHash', () => {
  const { buyer, out, reveal } = sellerDelivers()
  const again = reencryptForVerification(reveal, buyer.publicKey, ref)
  assert.equal(again.ciphertextHash, out.ciphertextHash)
  assert.deepEqual(again.blob, out.blob)
})

test('re-encryption gives a different hash for another job, chain, escrow, buyer key or deliverable', () => {
  const { buyer, out, reveal } = sellerDelivers()
  const other = generateEncryptionKeyPair().publicKey
  const variants: [string, Hex][] = [
    ['jobId', reencryptForVerification(reveal, buyer.publicKey, { ...ref, jobId: 8n }).ciphertextHash],
    ['chainId', reencryptForVerification(reveal, buyer.publicKey, { ...ref, chainId: 1 }).ciphertextHash],
    ['escrow', reencryptForVerification(reveal, buyer.publicKey, { ...ref, escrow: '0x2222222222222222222222222222222222222222' }).ciphertextHash],
    ['buyer key', reencryptForVerification(reveal, other, ref).ciphertextHash],
    ['deliverable', reencryptForVerification({ ...reveal, deliverable: deliverable.replace('17.2', '17.3') }, buyer.publicKey, ref).ciphertextHash],
  ]
  for (const [what, h] of variants) assert.notEqual(h, out.ciphertextHash, what)
})

test('decryption fails for a wrong job, wrong key, one flipped byte or unknown version', () => {
  const { buyer, out } = sellerDelivers()
  assert.throws(() => decryptDelivery(out.blob, buyer.secretKey, { ...ref, jobId: 8n }))
  assert.throws(() => decryptDelivery(out.blob, buyer.secretKey, { ...ref, chainId: 1 }))
  assert.throws(() => decryptDelivery(out.blob, generateEncryptionKeyPair().secretKey, ref))
  for (const i of [1, 40, out.blob.length - 1]) {
    const bad = out.blob.slice()
    bad[i] ^= 0x01
    assert.throws(() => decryptDelivery(bad, buyer.secretKey, ref), `byte ${i}`)
  }
  const v2 = out.blob.slice()
  v2[0] = 0x02
  assert.throws(() => decryptDelivery(v2, buyer.secretKey, ref), /version/)
  assert.throws(() => decryptDelivery(out.blob.subarray(0, 60), buyer.secretKey, ref), /short/)
})

test('fresh randomness per delivery: same input, different ephemeral key and hash', () => {
  const { publicKey } = generateEncryptionKeyPair()
  const a = encryptDelivery(deliverable, publicKey, ref)
  const b = encryptDelivery(deliverable, publicKey, ref)
  assert.notEqual(a.ephSk, b.ephSk)
  assert.notEqual(a.ciphertextHash, b.ciphertextHash)
})

test('low-order buyer key is rejected (all-zero shared secret)', () => {
  assert.throws(() => encryptDelivery(deliverable, bytesToHex(new Uint8Array(32)), ref))
})

test('specHash binds request and agent-context, and the boundary between them', () => {
  const h = computeSpecHash(request, agentContext)
  assert.equal(h, computeSpecHash(request, agentContext))
  assert.notEqual(h, computeSpecHash(request + ' ', agentContext))
  assert.notEqual(h, computeSpecHash(request, agentContext + ' '))
  assert.notEqual(computeSpecHash('ab', 'c'), computeSpecHash('a', 'bc'))
})

test('committed test vectors (test-vectors/delivery-v1.json) still match', () => {
  const file = JSON.parse(readFileSync(new URL('../test-vectors/delivery-v1.json', import.meta.url), 'utf8'))
  for (const { name, input: i, expected: e } of file.vectors) {
    const r: JobRef = { chainId: i.chainId, escrow: i.escrow as Address, jobId: BigInt(i.jobId) }
    assert.equal(computeSpecHash(i.request, i.agentContext), e.specHash, name)
    assert.equal(bytesToHex(deliveryAad(r)), e.aad, name)
    const { blob, ciphertextHash } = reencryptForVerification({ ...i, jobId: r.jobId }, i.buyerPk, r)
    assert.equal(bytesToHex(blob), e.blob, name)
    assert.equal(ciphertextHash, e.ciphertextHash, name)
    assert.equal(decryptDelivery(hexToBytes(e.blob), i.buyerSk, r), i.deliverable, name)
  }
})
