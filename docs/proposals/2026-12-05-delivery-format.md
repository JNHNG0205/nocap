# Proposal: one delivery format for the demos and the evaluator

**From:** C (Evaluator + Particle). **To:** A (Contracts), cc D (Agents + integration, owns the format per the handoff).
**Status:** accepted by the team on 2026-12-05; option (a) implemented (demos use the shared format, scripted check stays labelled). Option (b) waits for a live evaluator URL.
**Refs:** TRD 4.1, 4.2, 4.3, 5.2; TRD §17 change-log row 15; Contracts Handoff, sections C and D.

## The problem

The demos in `contracts/tachi/` and the evaluator service (`services/evaluator`) use different delivery formats. Today that's invisible, because the demos grade their own jobs with a scripted check (`evaluate()` in `delivery.ts`, reason labelled "scripted deterministic checks (demo)"). The moment a demo job reaches the real evaluator, every delivery fails integrity. TRD 4.2 then discards the reveal, the job stays open, and the buyer is refunded at `finalDeadline`. An honest seller loses.

| | `contracts/tachi/delivery.ts` (demo) | `packages/shared` (evaluator) |
|---|---|---|
| Wire format | `ephPub(32) ‖ nonce(24) ‖ ct` | `0x01 ‖ ephPub(32) ‖ nonce(24) ‖ ct` |
| HKDF | salt `ephPub‖buyerPub`, info `"nocap-delivery-v1"` | salt empty, info `"nocap-v1"‖ephPub‖buyerPub` |
| AEAD associated data | none | `chainId(32) ‖ escrow(20) ‖ jobId(32)` |
| `specHash` | `keccak256(request ‖ agentContext)` | `keccak256(abi.encode(keccak256(request), keccak256(agentContext)))` |
| `ciphertextHash` | `keccak256(blob)` | `keccak256(blob)` (same) |
| CID | CIDv1 raw, sha256 | CIDv1 raw, sha256 (same) |

## Proposal

Use the `packages/shared` format everywhere. It is already what TRD §17 row 15 fixed ("Delivery AAD binds chainId, escrow and jobId; byte format fixed"). It also closes two gaps in the demo format:

1. **No job binding.** Without AAD, a ciphertext delivered for job 7 also decrypts as a valid delivery for job 9 to the same buyer key. A seller could reuse one paid delivery across jobs. The AAD pins it to one chain, one escrow and one job.
2. **Ambiguous spec hash.** Plain concatenation means `("ab", "c")` and `("a", "bc")` hash the same. A seller could move text between the request and its agent-context, for example a looser output schema, without changing `specHash`. Hashing each part separately removes that.

The version byte lets D change the format later without breaking old jobs.

## What changes (A's files only; about 30 lines)

**`contracts/tachi/delivery.ts`:** replace the local `encrypt` and `specHashOf` with the shared ones. `makeDelivery` gains the job's coordinates, which the seller knows at submit time.

```ts
import { encryptDelivery, ciphertextHash, specHash } from "@nocap/shared";

export const specHashOf = specHash;

export async function makeDelivery(body: unknown, buyerEncPub: Uint8Array,
                                   job: { chainId: bigint; escrow: Hex; jobId: bigint }) {
  const plaintext = JSON.stringify(body);
  const ephPriv = x25519.utils.randomSecretKey();
  const nonce = new Uint8Array(randomBytes(24));
  const blob = encryptDelivery({ plaintext, buyerPub: buyerEncPub, ephPriv, nonce, ...job });
  const cid = CID.createV1(raw.code, await sha256.digest(blob)).toString();
  return { cid, ciphertext: blob, ciphertextHash: ciphertextHash(blob), reveal: { plaintext, ephPriv, nonce } };
}
```

**`demo.ts` / `sepolia-demo.ts`:** pass `{ chainId, escrow: D.Escrow, jobId: job.id }` to `makeDelivery`, and in `demo.ts:179` re-encrypt with `encryptDelivery` for the check. `@nocap/shared` is added to `contracts/tachi/package.json` as `workspace:*`.

**Scripted evaluator.** Two options, A's call:
- **(a) Keep it, relabelled.** `evaluate()` stays for the scripted demo run. It uses the shared functions, and the screen and log say "scripted check (demo)". This is the cheapest option and satisfies invariant 7 ("simulated exchanges are labelled").
- **(b) Hand off to the real evaluator (C's preference for the recorded demo).** The demo stops after `requestEvaluation` and posts the reveal to the evaluator's `POST /reveal` endpoint (role C tech doc §8.6). The evaluator service decides and pins `reason.json`. That shows the actual product, including the LLM relevance step, on chain.

Doing (a) now and (b) for the recording is fine.

## What does not change

- Contracts, ABIs and events: no redeploy.
- `ciphertextHash` and CID rules: identical.
- Jobs already finished on Sepolia and Tachi stay as they are. Only new demo runs use the new format.

## Checks

- C adds a test vector to `packages/shared` built from a real demo job (fixed keys and nonce). Then `demo.ts`'s output and the evaluator's `checkReveal` are compared byte for byte.
- After A's change: one `demo:sepolia` run where the evaluator service, not the script, completes job 1 and rejects job 2.

## Asks

- **A:** agree to the change in `contracts/tachi/`, and pick (a), (b) or both. C can open the PR if A prefers.
- **D:** confirm the shared format as canonical, since the handoff gives D ownership of it.
