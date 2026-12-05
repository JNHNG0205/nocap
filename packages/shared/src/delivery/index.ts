// Encrypted delivery and spec hash (TRD 3.2, 4.1–4.3). Format spec: ../../ENCRYPTION.md.
// The evaluator (C) reproduces ciphertextHash with reencryptForVerification, so any change
// here is a format change: bump VERSION and the info/tag strings, and regenerate test vectors.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concatBytes, randomBytes } from '@noble/hashes/utils.js'
import { bytesToHex, encodeAbiParameters, hexToBytes, keccak256, stringToBytes, type Address, type Hex } from 'viem'

export const VERSION = 0x01
const SPEC_TAG = 'nocap-spec-v1'
const HKDF_INFO = stringToBytes('nocap-delivery-v1')
const KEY_LEN = 32
const NONCE_LEN = 24
const TAG_LEN = 16
const HEADER_LEN = 1 + 32 + NONCE_LEN

/** Which job a ciphertext belongs to. Always take these from the chain, never from the seller. */
export type JobRef = { chainId: number; escrow: Address; jobId: bigint }

/** What the seller sends the evaluator off-chain in a dispute (TRD 4.2). */
export type DisputeReveal = {
  jobId: bigint
  request: string
  agentContext: string
  deliverable: string
  ephSk: Hex // 32 bytes
  nonce: Hex // 24 bytes
}

/** keccak256(abi.encode(string "nocap-spec-v1", string request, string agentContext)). */
export function computeSpecHash(request: string, agentContext: string): Hex {
  return keccak256(
    encodeAbiParameters([{ type: 'string' }, { type: 'string' }, { type: 'string' }], [SPEC_TAG, request, agentContext]),
  )
}

/** AEAD associated data: abi.encode(uint256 chainId, address escrow, uint256 jobId), 96 bytes. */
export function deliveryAad({ chainId, escrow, jobId }: JobRef): Uint8Array {
  return hexToBytes(
    encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }], [BigInt(chainId), escrow, jobId]),
  )
}

/** Buyer key pair. The public key goes into fund() as buyerEncKey and into ENS nocap.enc-pubkey. */
export function generateEncryptionKeyPair(): { secretKey: Hex; publicKey: Hex } {
  const sk = randomBytes(32)
  return { secretKey: bytesToHex(sk), publicKey: bytesToHex(x25519.getPublicKey(sk)) }
}

function deriveKey(ephPk: Uint8Array, buyerPk: Uint8Array, shared: Uint8Array): Uint8Array {
  return hkdf(sha256, shared, concatBytes(ephPk, buyerPk), HKDF_INFO, KEY_LEN)
}

function seal(deliverable: string, ephSk: Uint8Array, nonce: Uint8Array, buyerPk: Hex, ref: JobRef) {
  if (ephSk.length !== 32) throw new Error('ephSk must be 32 bytes')
  if (nonce.length !== NONCE_LEN) throw new Error('nonce must be 24 bytes')
  const pk = hexToBytes(buyerPk)
  if (pk.length !== 32) throw new Error('buyerPk must be 32 bytes')
  const ephPk = x25519.getPublicKey(ephSk)
  // Throws on low-order buyer keys (all-zero shared secret).
  const key = deriveKey(ephPk, pk, x25519.getSharedSecret(ephSk, pk))
  const ct = xchacha20poly1305(key, nonce, deliveryAad(ref)).encrypt(stringToBytes(deliverable))
  const blob = concatBytes(Uint8Array.of(VERSION), ephPk, nonce, ct)
  return { blob, ciphertextHash: keccak256(blob) }
}

/**
 * Seller side (TRD 4.1). Upload `blob` to IPFS and call submit(jobId, cid, ciphertextHash).
 * Keep ephSk and nonce: they are revealed to the evaluator if the buyer doesn't confirm.
 * Never reuse ephSk across jobs.
 */
export function encryptDelivery(deliverable: string, buyerPk: Hex, ref: JobRef) {
  const ephSk = randomBytes(32)
  const nonce = randomBytes(NONCE_LEN)
  return { ...seal(deliverable, ephSk, nonce, buyerPk, ref), ephSk: bytesToHex(ephSk), nonce: bytesToHex(nonce) }
}

/** Buyer side. Throws if the blob is malformed, tampered with, or made for another job or key. */
export function decryptDelivery(blob: Uint8Array, buyerSk: Hex, ref: JobRef): string {
  if (blob.length < HEADER_LEN + TAG_LEN) throw new Error('blob too short')
  if (blob[0] !== VERSION) throw new Error(`unknown delivery version ${blob[0]}`)
  const ephPk = blob.subarray(1, 33)
  const nonce = blob.subarray(33, HEADER_LEN)
  const sk = hexToBytes(buyerSk)
  const key = deriveKey(ephPk, x25519.getPublicKey(sk), x25519.getSharedSecret(sk, ephPk))
  const pt = xchacha20poly1305(key, nonce, deliveryAad(ref)).decrypt(blob.subarray(HEADER_LEN))
  return new TextDecoder('utf-8', { fatal: true }).decode(pt)
}

/**
 * Evaluator side (TRD 4.2 step 3). `buyerPk` and `ref` must come from the chain (JobFunded,
 * job storage), not from the reveal. Compare the result with the on-chain ciphertextHash.
 */
export function reencryptForVerification(reveal: DisputeReveal, buyerPk: Hex, ref: JobRef) {
  return seal(reveal.deliverable, hexToBytes(reveal.ephSk), hexToBytes(reveal.nonce), buyerPk, ref)
}
