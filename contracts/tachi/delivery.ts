/**
 * Encrypted delivery (TRD 4) and the evaluator's deterministic checks (TRD 4.2, 5.2 steps 1-2),
 * shared by the Tachi and Sepolia demos. First version; D owns the canonical format.
 *
 * ECIES: X25519 with a seller-generated ephemeral key, HKDF-SHA256 (info "nocap-delivery-v1"),
 * XChaCha20-Poly1305. Wire format: ephemeralPub(32) || nonce(24) || ciphertext.
 */
import { randomBytes } from "node:crypto";
import { x25519 } from "@noble/curves/ed25519.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";
import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";
import { concat, keccak256, toBytes, type Hex } from "viem";

export function encrypt(plaintext: Uint8Array, recipientPub: Uint8Array, ephPriv: Uint8Array, nonce: Uint8Array) {
  const ephPub = x25519.getPublicKey(ephPriv);
  const shared = x25519.getSharedSecret(ephPriv, recipientPub);
  const key = hkdf(nobleSha256, shared, concat([ephPub, recipientPub]), toBytes("nocap-delivery-v1"), 32);
  return concat([ephPub, nonce, xchacha20poly1305(key, nonce).encrypt(plaintext)]);
}

export const specHashOf = (request: string, agentContext: string): Hex =>
  keccak256(concat([toBytes(request), toBytes(agentContext)]));

/** Seller side: encrypt to the buyer, compute the CIDv1 and the hash `submit` records. Keeps the reveal. */
export async function makeDelivery(body: unknown, buyerEncPub: Uint8Array) {
  const plaintext = toBytes(JSON.stringify(body));
  const ephPriv = x25519.utils.randomSecretKey();
  const nonce = new Uint8Array(randomBytes(24));
  const ciphertext = encrypt(plaintext, buyerEncPub, ephPriv, nonce);
  const cid = CID.createV1(raw.code, await sha256.digest(ciphertext)).toString();
  return { cid, ciphertext, ciphertextHash: keccak256(ciphertext), reveal: { plaintext, ephPriv, nonce } };
}

/** Evaluator side: integrity (spec + ciphertext hashes) and format (required fields). No LLM step. */
export function evaluate(args: {
  request: string; agentContext: string; specHash: Hex; ciphertextHash: Hex; buyerEncPub: Uint8Array;
  reveal: { plaintext: Uint8Array; ephPriv: Uint8Array; nonce: Uint8Array };
}) {
  const { reveal } = args;
  const specHash = specHashOf(args.request, args.agentContext) === args.specHash;
  const ciphertextHash = keccak256(encrypt(reveal.plaintext, args.buyerEncPub, reveal.ephPriv, reveal.nonce)) === args.ciphertextHash;
  const required = (JSON.parse(args.agentContext).outputSchema?.required ?? []) as string[];
  const body = JSON.parse(new TextDecoder().decode(reveal.plaintext));
  const format = required.every((k) => k in body);
  return { pass: specHash && ciphertextHash && format, checks: { specHash, ciphertextHash, format } };
}
