# Notes from D (agents and integration) to teammates

Each section is self-contained so it can be pasted into chat. Owner of this file: D.

## For A and C: one delivery format (`@nocap/shared/delivery`)

> **Superseded Dec 6:** D adopted C's format (`docs/role-c-technical.md` §3.1–3.2). See `docs/handoff-agents.md`.

A's handoff gives D the encryption format. `packages/shared` is the only delivery format from now on
(spec: `packages/shared/ENCRYPTION.md`, test vectors: `packages/shared/test-vectors/delivery-v1.json`).

**Ask:** `contracts/tachi/delivery.ts` should import from `@nocap/shared/delivery` (`computeSpecHash`,
`encryptDelivery`, `decryptDelivery`, `reencryptForVerification`), or be removed. C's evaluator must use the
same functions. Past Tachi and Sepolia demo runs stay as they are; new runs should use the shared format.

Same primitives on both sides (X25519 with a seller ephemeral key, HKDF-SHA256 with salt `ephPk ‖ buyerPk`
and info `nocap-delivery-v1`, XChaCha20-Poly1305). Three differences:

| | `contracts/tachi/delivery.ts` | `@nocap/shared/delivery` | Why ours is safer |
|---|---|---|---|
| specHash | `keccak256(request ‖ agentContext)`, raw bytes | `keccak256(abi.encode("nocap-spec-v1", request, agentContext))` | Raw concatenation has no boundary: `("ab","c")` and `("a","bc")` hash the same, so in a dispute bytes can move between the request and the agent-context (e.g. part of the outputSchema) without changing specHash. `abi.encode` length-prefixes each string; the tag keeps the hash from colliding with any other keccak use. |
| Version byte | none: `ephPub(32) ‖ nonce(24) ‖ ct` | `0x01 ‖ ephPub(32) ‖ nonce(24) ‖ ct` | A reader rejects an unknown format instead of failing to decrypt it as garbage, and the format can change later without guessing which version a pinned blob is. |
| AEAD associated data | none | `abi.encode(uint256 chainId, address escrow, uint256 jobId)` | Without it a blob is not tied to a job: a seller can submit the same ciphertext (same `ciphertextHash`) to several jobs from the same buyer, or reuse one from another job or chain, and the evaluator's re-encryption check (TRD 4.2) still passes. With it, a blob only decrypts and re-encrypts for its own job. |

Take `buyerEncKey` (from `JobFunded`), `chainId`, `escrow` and `jobId` from the chain, never from the reveal.

## For A (contracts): resolved

- Addresses: D reads `contracts/deployments/<chainId>.json` (`Escrow`, `MockUSDC`, `startBlock`) via
  `@nocap/shared/addresses`; `config/addresses.*.json` are gone.
- ABI: `packages/shared/src/escrow/abi.ts` is generated from `contracts/out` (`pnpm --filter @nocap/shared gen:abi`);
  a test fails if it is stale. No `getJob` needed: D reads `jobs(id)` plus `JobFunded` / `JobSubmitted` logs.
- Anvil: tests and seeding deploy your MockUSDC, EvaluatorRegistry and Escrow from `contracts/out` with
  `Deploy.s.sol`'s arguments. D's stub escrow is deleted.
- Deadlines: the 600 s confirm window works for Sepolia seeding: buyers get 300 s to confirm, sellers request
  evaluation with 300 s left (`services/agents/scenarios/deadlines.json`, checked against `confirmWindow()`).

## For B (auditor)

- **Escrow jobs are direct buyer→seller payments.** The escrow is on the hub list, so tracing stops there, but a
  completed job is still a payment from `buyer` to `seller` (take them from `JobFunded`). Scenario 4
  (WeatherBot ⇄ NewsBot, $10 each way within an hour) pays only through the escrow; if escrow jobs aren't treated
  as buyer→seller transfers for TRD 6.5 step 2, the swap is never detected and the statement isn't $10 swapped.
- **Funding must come before the purchase.** Because escrow jobs count as buyer→seller payments,
  WeatherBot's $10 of purchases from NewsBot is a 1-hop path WeatherBot→NewsBot. If TRD 6.5 step 1
  counts it, NewsBot is labelled self-paid before step 2 is reached: $50 self-paid, $0 swapped.
  The seeding orders it so NewsBot buys first (own minted USDC) and WeatherBot buys back after,
  within the hour. Please only count transfers made *before* a buyer's purchases as funding paths
  for step 1; step 2 (seller paid the buyer, similar amount, within the window) then catches the swap.
- **Mock USDC mints are `Transfer`s from `0x0`.** Please treat the zero address as a hub (or skip mints), so two
  wallets that both minted aren't linked through it.
- **One gas faucet.** All demo gas comes from one dedicated wallet. Please list it in `config/hub-list.json` with type
  `faucet`, so shared gas funding never creates a false link. Address coming with the scenario manifest.
- **One simulated exchange.** Scenario 3 and 5 buyers are funded from one wallet, to be listed with type
  `simulated-exchange` (TRD 6.3), labelled on the dashboard.
- **Seed list.** D runs the 3 seed-list sellers; their addresses come with the manifest for `config/seed-list.json`.
- **Scenario manifest:** `services/agents/scenarios/manifest.json` + README. Every demo wallet, its role, gas and
  USDC source, expected label and dollar amount, plus the ordered steps. `expected` is the PRD 7 statement.
  Stable wallets (faucet, sim-exchange, sellers, seed sellers) have fixed addresses from one mnemonic;
  I will send you the addresses for the hub list and seed list.
- **Index `eth_getLogs` in block chunks.** Don't rely on a provider that accepts the whole range from A's
  `startBlock` (Sepolia 12275646, in `contracts/deployments/11155111.json`) to the head in one call: many cap the
  block range or the result count, and the range grows by about 7,200 blocks a day. Scan
  `[startBlock, endBlock]` in fixed windows (2,000 blocks, the same as Tachi's `tachi_evmLogs` cap, works on
  both chains), halve a window and retry when the provider refuses it, and keep the last block indexed in
  SQLite so reruns resume. For invariant 3: fix `endBlock` as an input recorded in the statement (not
  `latest`), and order events by `(blockNumber, logIndex)`, so chunk size and provider never change the bytes.

## For C (evaluator)

- Delivery format: `packages/shared/ENCRYPTION.md`, import from `@nocap/shared/delivery` (see "For A and C" above).
- TRD 4.2: check `computeSpecHash(reveal.request, reveal.agentContext) == specHash` and
  `reencryptForVerification(reveal, buyerEncKey, { chainId, escrow, jobId }).ciphertextHash == ciphertextHash`;
  reject if either differs. Take `buyerEncKey` (`JobFunded` event), `chainId`, `escrow`, `jobId` from the chain, never from the reveal.
- Test vectors: `packages/shared/test-vectors/delivery-v1.json` (read as UTF-8).
- **Reveal intake (built on D's side, please confirm).** TRD 4.2 doesn't fix the transport. Sellers now
  `POST <EVALUATOR_URL>/reveal` with the `DisputeReveal` JSON, `jobId` as a decimal string, over HTTPS only
  (`postReveal` in `services/agents/src/seller.ts`). Reply 2xx only once the reveal is stored: anything else is
  retried on the next watcher pass. If you want another shape, tell D; it's one function.
- **Takeovers (needed for Sepolia seeding).** Your evaluator must decide jobs assigned to other evaluators once
  their `evalDeadline` has passed: from `block.timestamp > evalDeadline` up to `finalDeadline` (600 s each on
  Sepolia), any approved evaluator that isn't the buyer or seller may call `complete` / `reject`. Sellers send
  every reveal to the one intake (`EVALUATOR_URL`), so keep reveals for all jobs, not only yours, and watch
  `EvaluationRequested` for jobs still `UnderEvaluation` past their `evalDeadline`. Without this, an assigned
  evaluator that is removed or down means a refund to the buyer after `finalDeadline`.
- **Remove A's two test evaluators before seeding.** Once your Bloxchain account holds governance
  (`handOverGovernance`, run by A), `add` your evaluator key and `remove` `0x94cf43825e9821B5404c7c6016EcAFBD02efaeBc`
  and `0xa3bbD2cD55d28992813Ea61A09Ec3002A71b6A7A` as governed requests (TRD 9.3). Otherwise the escrow's
  round-robin assigns about two thirds of disputed jobs to keys nobody runs. Details:
  `docs/sepolia-seeding-checklist.md`, section 1.
