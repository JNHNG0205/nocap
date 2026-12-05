/**
 * Encrypted delivery (TRD 4) and the demo's scripted integrity + format check (TRD 4.2, 5.2 steps 1-2),
 * shared by the Tachi and Sepolia demos. The format is the canonical one in @nocap/shared
 * (TRD 4.1, §17 row 15): 0x01 || ephPub || nonce || XChaCha20-Poly1305(ct) with AAD chainId||escrow||jobId,
 * and specHash = keccak256(abi.encode(keccak256(request), keccak256(agentContext))).
 * The real evaluator (services/evaluator) verifies the same bytes; see docs/proposals/2026-12-05-delivery-format.md.
 */
import { randomBytes } from "node:crypto";
import { x25519 } from "@noble/curves/ed25519.js";
import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";
import { ciphertextHash, encryptDelivery, specHash, type Hex } from "@nocap/shared";

export type JobRef = { chainId: bigint; escrow: Hex; jobId: bigint };

export const specHashOf = (request: string, agentContext: string): Hex => specHash(request, agentContext);

/** Seller side: encrypt to the buyer for this job, compute the CIDv1 and the hash `submit` records. Keeps the reveal. */
export async function makeDelivery(body: unknown, buyerEncPub: Uint8Array, job: JobRef) {
  const plaintext = JSON.stringify(body);
  const ephPriv = x25519.utils.randomSecretKey();
  const nonce = new Uint8Array(randomBytes(24));
  const ciphertext = encryptDelivery({ plaintext, buyerPub: buyerEncPub, ephPriv, nonce, ...job });
  const cid = CID.createV1(raw.code, await sha256.digest(ciphertext)).toString();
  return { cid, ciphertext, ciphertextHash: ciphertextHash(ciphertext), reveal: { plaintext, ephPriv, nonce } };
}

/** Scripted demo check (labelled as such on screen): integrity (spec + ciphertext hashes) and format (required fields). No LLM step. */
export function evaluate(args: {
  request: string; agentContext: string; specHash: Hex; ciphertextHash: Hex; buyerEncPub: Uint8Array; job: JobRef;
  reveal: { plaintext: string; ephPriv: Uint8Array; nonce: Uint8Array };
}) {
  const { reveal } = args;
  const specOk = specHashOf(args.request, args.agentContext) === args.specHash;
  const blob = encryptDelivery({ plaintext: reveal.plaintext, buyerPub: args.buyerEncPub, ephPriv: reveal.ephPriv, nonce: reveal.nonce, ...args.job });
  const cipherOk = ciphertextHash(blob) === args.ciphertextHash;
  const required = (JSON.parse(args.agentContext).outputSchema?.required ?? []) as string[];
  const body = JSON.parse(reveal.plaintext);
  const format = required.every((k) => k in body);
  return { pass: specOk && cipherOk && format, checks: { specHash: specOk, ciphertextHash: cipherOk, format } };
}
