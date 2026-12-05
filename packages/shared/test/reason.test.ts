import { expect, test } from 'vitest'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from 'viem'
import { encodeReason, hashFromReasonCid, reasonCid, reasonHash, type ReasonDoc } from '../src/index.js'
import { CID } from 'multiformats/cid'
import * as Digest from 'multiformats/hashes/digest'

const h = (c: string) => `0x${c.repeat(40)}` as const
const h32 = (c: string) => `0x${c.repeat(64)}` as const

function sampleDoc(): ReasonDoc {
  return {
    version: 'nocap-reason-v1',
    chainId: '11155111',
    escrow: h('a'),
    jobId: '12',
    evaluator: h('b'),
    code: 'git:abc123',
    verdict: 'reject',
    rejectCode: 'FORMAT',
    checks: {
      availability: { ok: true, cid: 'bafyx', ciphertextHash: h32('c') },
      integrity: { ok: true, specHash: h32('d'), ciphertextHash: h32('c') },
      format: { ok: false, errors: [{ schemaPath: '#/properties/tempC/type', keyword: 'type', message: 'must be "number" é' }] },
      relevance: null,
    },
  }
}

function deepSort(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(deepSort)
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, deepSort((v as any)[k])]))
  return v
}
function reorderKeysDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reorderKeysDeep)
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.keys(v).sort().reverse().map((k) => [k, reorderKeysDeep((v as any)[k])]))
  return v
}

test('canonical: key order irrelevant, sorted, no whitespace', () => {
  const a = encodeReason(sampleDoc())
  const b = encodeReason(reorderKeysDeep(sampleDoc()) as ReasonDoc)
  expect(a).toEqual(b)
  expect(new TextDecoder().decode(a)).toBe(JSON.stringify(deepSort(sampleDoc())))
})

test('reasonHash is sha256 of the bytes', () => {
  const bytes = encodeReason(sampleDoc())
  expect(reasonHash(bytes)).toBe(bytesToHex(sha256(bytes)))
})

test('cid round trip', () => {
  const hash = reasonHash(encodeReason(sampleDoc()))
  const cid = reasonCid(hash)
  expect(cid.startsWith('bafkrei')).toBe(true)
  expect(hashFromReasonCid(cid)).toBe(hash)
})

test('hashFromReasonCid rejects wrong version/codec/hash', () => {
  const d = sha256(new Uint8Array([1]))
  expect(() => hashFromReasonCid(CID.create(1, 0x70, Digest.create(0x12, d)).toString())).toThrow()
  expect(() => hashFromReasonCid(CID.create(1, 0x55, Digest.create(0x1b, d)).toString())).toThrow()
  expect(() => hashFromReasonCid(CID.create(0, 0x70, Digest.create(0x12, d)).toString())).toThrow()
})

test('rejects numbers and bigints anywhere', () => {
  expect(() => encodeReason({ ...sampleDoc(), jobId: 12 as any })).toThrow()
  expect(() => encodeReason({ ...sampleDoc(), jobId: 12n as any })).toThrow()
  const d = sampleDoc()
  ;(d.checks.format as any).errors[0].extra = 1
  expect(() => encodeReason(d)).toThrow()
})
