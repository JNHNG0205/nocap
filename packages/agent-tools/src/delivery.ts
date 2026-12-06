// D's side of the delivery format: fresh randomness around the shared primitives.
// The format itself is C's, frozen in docs/role-c-technical.md §3.1–3.2 (@nocap/shared, src/crypto/).
import { x25519 } from '@noble/curves/ed25519.js'
import { randomBytes } from '@noble/hashes/utils.js'
import { ciphertextHash, decryptDelivery, encryptDelivery } from '@nocap/shared'
import { bytesToHex, hexToBytes, type Address, type Hex } from 'viem'

export { specHash } from '@nocap/shared'

/** Which job a ciphertext belongs to. Always take these from the chain, never from the seller. */
export type JobRef = { chainId: number; escrow: Address; jobId: bigint }

/** What the seller POSTs to C's evaluator in a dispute (TRD 4.2; C's server.ts). */
export type DisputeReveal = JobRef & {
  request: string
  agentContext: string
  deliverable: string
  ephPriv: Hex // 32 bytes
  nonce: Hex // 24 bytes
}

/** Buyer key pair. The public key goes into fund() as buyerEncKey and into ENS nocap.enc-pubkey. */
export function generateEncryptionKeyPair(): { secretKey: Hex; publicKey: Hex } {
  const sk = randomBytes(32)
  return { secretKey: bytesToHex(sk), publicKey: bytesToHex(x25519.getPublicKey(sk)) }
}

/** Seller: encrypt to the buyer with a fresh ephemeral key and nonce. Keep ephPriv and nonce: they are the reveal. */
export function sealDelivery(content: string, buyerEncKey: Hex, ref: JobRef) {
  const ephPriv = randomBytes(32)
  const nonce = randomBytes(24)
  const blob = encryptDelivery({
    plaintext: content,
    buyerPub: hexToBytes(buyerEncKey),
    ephPriv,
    nonce,
    chainId: BigInt(ref.chainId),
    escrow: ref.escrow,
    jobId: ref.jobId,
  })
  return { blob, ciphertextHash: ciphertextHash(blob), ephPriv: bytesToHex(ephPriv), nonce: bytesToHex(nonce) }
}

/** Buyer: decrypt a blob already checked against the on-chain ciphertextHash. */
export function openDelivery(blob: Uint8Array, buyerSk: Hex, ref: JobRef): string {
  return decryptDelivery({ blob, buyerPriv: hexToBytes(buyerSk), chainId: BigInt(ref.chainId), escrow: ref.escrow, jobId: ref.jobId })
}

/** Recompute ciphertextHash from a reveal, as C's evaluator does (integrity.ts). */
export function revealCiphertextHash(reveal: DisputeReveal, buyerEncKey: Hex): Hex {
  return ciphertextHash(
    encryptDelivery({
      plaintext: reveal.deliverable,
      buyerPub: hexToBytes(buyerEncKey),
      ephPriv: hexToBytes(reveal.ephPriv),
      nonce: hexToBytes(reveal.nonce),
      chainId: BigInt(reveal.chainId),
      escrow: reveal.escrow,
      jobId: reveal.jobId,
    }),
  )
}
