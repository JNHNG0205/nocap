import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { concatBytes } from '@noble/hashes/utils.js'
import { hexToBytes, keccak256, numberToBytes, toBytes, type Hex } from 'viem'

// Delivery encryption v1 (role C tech §3.1, frozen).
const VERSION = 1
const INFO = toBytes('nocap-v1')

/** aad = uint256BE(chainId) || escrow(20 B) || uint256BE(jobId), 84 bytes. */
export function buildAad(chainId: bigint, escrow: Hex, jobId: bigint): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(escrow)) throw new Error('escrow must be a 20-byte hex address')
  const addr = hexToBytes(escrow)
  return concatBytes(numberToBytes(chainId, { size: 32 }), addr, numberToBytes(jobId, { size: 32 }))
}

function deriveKey(shared: Uint8Array, ephPub: Uint8Array, buyerPub: Uint8Array): Uint8Array {
  return hkdf(sha256, shared, new Uint8Array(0), concatBytes(INFO, ephPub, buyerPub), 32)
}

export function encryptDelivery(a: {
  plaintext: string
  buyerPub: Uint8Array
  ephPriv: Uint8Array
  nonce: Uint8Array
  chainId: bigint
  escrow: Hex
  jobId: bigint
}): Uint8Array {
  if (a.buyerPub.length !== 32) throw new Error('buyerPub must be 32 bytes')
  if (a.nonce.length !== 24) throw new Error('nonce must be 24 bytes')
  const ephPub = x25519.getPublicKey(a.ephPriv)
  const shared = x25519.getSharedSecret(a.ephPriv, a.buyerPub)
  const key = deriveKey(shared, ephPub, a.buyerPub)
  const aad = buildAad(a.chainId, a.escrow, a.jobId)
  const ct = xchacha20poly1305(key, a.nonce, aad).encrypt(toBytes(a.plaintext))
  return concatBytes(Uint8Array.of(VERSION), ephPub, a.nonce, ct)
}

export function decryptDelivery(a: {
  blob: Uint8Array
  buyerPriv: Uint8Array
  chainId: bigint
  escrow: Hex
  jobId: bigint
}): string {
  const { blob } = a
  if (blob.length < 1 + 32 + 24 + 16) throw new Error('blob too short')
  if (blob[0] !== VERSION) throw new Error('unsupported blob version')
  const ephPub = blob.slice(1, 33)
  const nonce = blob.slice(33, 57)
  const ct = blob.slice(57)
  const buyerPub = x25519.getPublicKey(a.buyerPriv)
  const shared = x25519.getSharedSecret(a.buyerPriv, ephPub)
  const key = deriveKey(shared, ephPub, buyerPub)
  const pt = xchacha20poly1305(key, nonce, buildAad(a.chainId, a.escrow, a.jobId)).decrypt(ct)
  return new TextDecoder('utf-8', { fatal: true }).decode(pt)
}

export function ciphertextHash(blob: Uint8Array): Hex {
  return keccak256(blob)
}
