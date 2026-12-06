import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { x25519 } from '@noble/curves/ed25519.js'
import { hexToBytes, bytesToHex, type Hex } from 'viem'
import { buildAad, ciphertextHash, decryptDelivery, encryptDelivery } from '../src/index.js'

const utf8Len = (s: string) => new TextEncoder().encode(s).length
const base = {
  plaintext: '{"tempC":21.5,"city":"東京 ☀️"}',
  chainId: 11155111n,
  escrow: '0x00000000000000000000000000000000000E5C40' as Hex,
  jobId: 7n,
  ephPriv: hexToBytes(('0x' + '11'.repeat(32)) as Hex),
  nonce: hexToBytes(('0x' + '22'.repeat(24)) as Hex),
}
const buyerPriv = hexToBytes(('0x' + '33'.repeat(32)) as Hex)
const buyerPub = x25519.getPublicKey(buyerPriv)

test('blob layout', () => {
  const b = encryptDelivery({ ...base, buyerPub })
  expect(b[0]).toBe(1)
  expect(b.length).toBe(1 + 32 + 24 + utf8Len(base.plaintext) + 16)
  expect(b.slice(1, 33)).toEqual(x25519.getPublicKey(base.ephPriv))
  expect(b.slice(33, 57)).toEqual(base.nonce)
})
test('round trip incl. non-ASCII', () =>
  expect(
    decryptDelivery({ blob: encryptDelivery({ ...base, buyerPub }), buyerPriv, chainId: base.chainId, escrow: base.escrow, jobId: base.jobId }),
  ).toBe(base.plaintext))
test.each([
  ['chainId', 1n],
  ['jobId', 8n],
  ['escrow', '0x00000000000000000000000000000000000E5C41'],
])('AAD binds %s', (k, v) =>
  expect(ciphertextHash(encryptDelivery({ ...base, buyerPub, [k]: v }))).not.toBe(
    ciphertextHash(encryptDelivery({ ...base, buyerPub })),
  ))
test('aad is 84 bytes BE', () => {
  const a = buildAad(1n, base.escrow, 2n)
  expect(a.length).toBe(84)
  expect(a[31]).toBe(1)
  expect(a[83]).toBe(2)
})
test('rejects wrong-size buyerPub', () =>
  expect(() => encryptDelivery({ ...base, buyerPub: buyerPub.slice(1) })).toThrow())

const enc = encryptDelivery({ ...base, buyerPub })
const dargs = { blob: enc, buyerPriv, chainId: base.chainId, escrow: base.escrow, jobId: base.jobId }
test.each([
  ['jobId', 8n],
  ['chainId', 1n],
  ['escrow', '0x00000000000000000000000000000000000E5C41'],
])('decrypt with wrong %s throws', (k, v) => expect(() => decryptDelivery({ ...dargs, [k]: v })).toThrow())
test('tampered blob throws', () => {
  const t = enc.slice(); t[t.length - 1] ^= 1
  expect(() => decryptDelivery({ ...dargs, blob: t })).toThrow()
})
test('wrong version byte throws', () => {
  const t = enc.slice(); t[0] = 2
  expect(() => decryptDelivery({ ...dargs, blob: t })).toThrow()
})
test('wrong-size nonce throws', () =>
  expect(() => encryptDelivery({ ...base, buyerPub, nonce: base.nonce.slice(1) })).toThrow())
test('odd-length escrow throws', () => expect(() => buildAad(1n, '0x123', 2n)).toThrow())

type Vec = {
  plaintext: string; buyerPriv: Hex; buyerPub: Hex; ephPriv: Hex; ephPub: Hex; nonce: Hex
  chainId: string; escrow: Hex; jobId: string; blob: Hex; ciphertextHash: Hex
}
const vectors: Vec[] = JSON.parse(readFileSync(new URL('./vectors/delivery-v1.json', import.meta.url), 'utf8'))

test('vectors reproduce', () => {
  expect(vectors.length).toBe(4)
  for (const v of vectors) {
    const blob = encryptDelivery({
      plaintext: v.plaintext, buyerPub: hexToBytes(v.buyerPub), ephPriv: hexToBytes(v.ephPriv),
      nonce: hexToBytes(v.nonce), chainId: BigInt(v.chainId), escrow: v.escrow, jobId: BigInt(v.jobId),
    })
    expect(bytesToHex(blob)).toBe(v.blob)
    expect(ciphertextHash(blob)).toBe(v.ciphertextHash)
    expect(bytesToHex(blob.slice(1, 33))).toBe(v.ephPub)
    expect(
      decryptDelivery({ blob: hexToBytes(v.blob), buyerPriv: hexToBytes(v.buyerPriv), chainId: BigInt(v.chainId), escrow: v.escrow, jobId: BigInt(v.jobId) }),
    ).toBe(v.plaintext)
  }
})
