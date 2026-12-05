# NoCap delivery encryption, format v1 (TRD 3.2, 4.1–4.3)

This is the fixed format TRD 4.3 asks for. Anyone with a dispute reveal can recompute
`specHash` and `ciphertextHash` from it. Code: `src/delivery/index.ts` (`@nocap/shared/delivery`).
Test vectors: `test-vectors/delivery-v1.json` (`@nocap/shared/test-vectors/delivery-v1.json`).

Changing anything below is a format change: new version byte, new tag strings, new vectors.

## Primitives

| Purpose | Primitive |
|---|---|
| Key agreement | X25519 (RFC 7748) |
| Key derivation | HKDF-SHA256 (RFC 5869) |
| AEAD | XChaCha20-Poly1305 (24-byte nonce, 16-byte tag; libsodium `crypto_aead_xchacha20poly1305_ietf`) |
| Hashes | keccak256 |
| Encoding | Solidity ABI `abi.encode` |

Libraries in this repo: `@noble/curves`, `@noble/ciphers`, `@noble/hashes`, `viem`.

## Keys

- The buyer has a long-term X25519 key pair. The 32-byte raw public key is `buyerEncKey` in
  `fund()` and, as `0x` hex, the ENS text record `nocap.enc-pubkey`.
- For every job the seller generates a fresh 32-byte ephemeral secret `ephSk` and a 24-byte
  `nonce`. They are revealed to the evaluator in a dispute, so **never reuse `ephSk`**:
  revealing it only exposes that one job's deliverable.

## specHash (TRD 3.2, 4.2 step 2)

```
specHash = keccak256(abi.encode(string "nocap-spec-v1", string request, string agentContext))
```

- `request`: the exact request string the buyer sends the seller.
- `agentContext`: the seller's exact ENSIP-26 `agent-context` text record string at hire time
  (JSON per `AgentContext` in the ENS module, which includes the price). No re-serialisation:
  hash the string as read from ENS.
- Strings are ABI-encoded as UTF-8 bytes. Solidity: `keccak256(abi.encode("nocap-spec-v1", request, agentContext))`.

## Encryption (TRD 4.1)

```
ephPk  = X25519(ephSk, 9)                                  // 32 bytes
shared = X25519(ephSk, buyerPk)                            // 32 bytes
key    = HKDF-SHA256(ikm = shared,
                     salt = ephPk ‖ buyerPk,               // 64 bytes
                     info = "nocap-delivery-v1",           // ASCII
                     L = 32)
aad    = abi.encode(uint256 chainId, address escrow, uint256 jobId)   // 96 bytes
ct     = XChaCha20-Poly1305-Encrypt(key, nonce, plaintext, aad)       // ciphertext ‖ 16-byte tag
blob   = 0x01 ‖ ephPk ‖ nonce ‖ ct                         // 1 + 32 + 24 + len(plaintext) + 16 bytes
ciphertextHash = keccak256(blob)
```

- `plaintext` = the deliverable string as UTF-8 bytes, no normalisation.
- `blob` is exactly the file uploaded to IPFS. "keccak256 of the ciphertext" in TRD 3.2/4.1
  means keccak256 of these file bytes, header included.
- `aad` binds the ciphertext to one job on one escrow on one chain. Sepolia and Tachi Signet run
  the same contract source, so `jobId` alone would repeat across deployments.
- Low-order buyer public keys (all-zero shared secret) are rejected; the seller can't deliver to
  such a key.

## Decryption (buyer)

Check `blob[0] == 0x01` and length ≥ 73. Split `ephPk = blob[1..33]`, `nonce = blob[33..57]`,
`ct = blob[57..]`. Derive `key` as above with `shared = X25519(buyerSk, ephPk)`, rebuild `aad`
from the job, decrypt. A tag failure means the blob was tampered with or made for another job or
key. Before decrypting, `confirm_delivery` also checks `keccak256(blob)` against the on-chain
`ciphertextHash`.

## Dispute reveal and verification (TRD 4.2)

The seller sends the evaluator, off-chain:

```ts
type DisputeReveal = { jobId, request, agentContext, deliverable, ephSk, nonce }
```

The evaluator:
1. Checks `computeSpecHash(request, agentContext) == job.specHash`.
2. Re-encrypts with `reencryptForVerification(reveal, buyerEncKey, { chainId, escrow, jobId })`
   and checks the result's `ciphertextHash == job.ciphertextHash`.
3. Rejects if either differs, whatever the content (TRD 4.3).

`buyerEncKey`, `chainId`, `escrow` and `jobId` must come from the chain, never from the reveal.
`reveal.jobId` only says which job the reveal is for.

## Checking an implementation

The vectors use fixed test-only keys (`0x01…`, `0x02…`, `0x03…`); never use them for real.
They were checked against two independent implementations: `cast abi-encode`/`cast keccak` for
`specHash` and `aad`, and Python (PyNaCl/libsodium + `cryptography`) for the full blob.
When loading the JSON, read it as UTF-8 (one deliverable contains `°`).

Regenerate only on a format change: `pnpm --filter @nocap/shared gen:vectors`.
