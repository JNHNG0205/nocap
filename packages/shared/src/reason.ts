import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from 'viem'
import { CID } from 'multiformats/cid'
import * as Digest from 'multiformats/hashes/digest'
import type { Hex } from 'viem'

export type RejectCode = 'NO_VALID_REVEAL' | 'UNAVAILABLE' | 'FORMAT' | 'RELEVANCE_FAIL' | 'RELEVANCE_UNSURE'

/** Exact §3.4 shape. All numeric-looking values are decimal strings. */
export type ReasonDoc = {
  version: 'nocap-reason-v1'
  chainId: string
  escrow: Hex
  jobId: string
  evaluator: Hex
  code: string
  verdict: 'complete' | 'reject'
  rejectCode: RejectCode | null
  checks: {
    availability: { ok: boolean; cid: string; ciphertextHash: Hex }
    integrity: { ok: boolean; specHash: Hex; ciphertextHash: Hex } | null
    format: { ok: boolean; errors: { instancePath: string; keyword: string; message: string }[] } | null
    relevance: { verdict: 'pass' | 'fail' | 'unsure'; reason: string; model: string; promptVersion: Hex; raw: string } | null
  }
}

function canon(v: unknown): string {
  if (typeof v === 'number' || typeof v === 'bigint') throw new Error('reason.json must not contain numbers; use decimal strings')
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (typeof v === 'object')
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  throw new Error(`unsupported value in reason.json: ${typeof v}`)
}

export const encodeReason = (doc: ReasonDoc): Uint8Array => new TextEncoder().encode(canon(doc))

export const reasonHash = (bytes: Uint8Array): Hex => bytesToHex(sha256(bytes))

const RAW = 0x55
const SHA2_256 = 0x12

export const reasonCid = (hash: Hex): string => CID.create(1, RAW, Digest.create(SHA2_256, hexToBytes(hash))).toString()

export function hashFromReasonCid(cid: string): Hex {
  const c = CID.parse(cid)
  if (c.version !== 1 || c.code !== RAW || c.multihash.code !== SHA2_256 || c.multihash.digest.length !== 32)
    throw new Error('not a CIDv1 raw sha2-256 CID')
  return bytesToHex(c.multihash.digest)
}
