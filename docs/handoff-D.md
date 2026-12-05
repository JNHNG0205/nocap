# Notes from D (agents and integration) to teammates

Each section is self-contained so it can be pasted into chat. Owner of this file: D.

## For A (contracts)

### `config/addresses.<chain>.json`
Three files, one per chain: `addresses.anvil.json`, `addresses.sepolia.json`, `addresses.tachi-signet.json`.

```json
{ "chainId": 11155111, "escrow": "0x…", "usdc": "0x…" }
```

- `chainId`: number. `escrow`, `usdc`: checksummed or lowercase `0x` addresses.
- Sepolia and Tachi files are committed with `null` placeholders (and a `null` Tachi chainId). Your deploy
  scripts overwrite them; add any other fields you need (registries, EvaluatorRegistry…) when you deploy.
- `@nocap/shared/addresses` reads them and throws, naming the file and field, if any of the three is null.
- `addresses.anvil.json` is written by D's stub-escrow deploy script; don't edit it.

### Escrow ABI: my guesses where TRD 3.3/3.4 is silent
The temporary ABI is in `packages/shared/src/escrow/abi.ts`, to be replaced by your Foundry output.
Please match it or tell me what differs:
- `fund(address seller, uint256 amount, uint64 expiry, bytes32 specHash, bytes buyerEncKey) returns (uint256 jobId)`.
  `expiry` is an absolute unix timestamp. `buyerEncKey` is the raw 32-byte X25519 key.
- `submit(uint256 jobId, string deliveryCid, bytes32 ciphertextHash)`, `confirm(uint256)`,
  `requestEvaluation(uint256)`, `complete(uint256, bytes32 reasonHash)`, `reject(uint256, bytes32 reasonHash)`,
  `claimRefund(uint256)`.
- Events: `jobId` indexed everywhere; also `buyer` and `seller` indexed in `JobFunded`, `by` in `JobCompleted`,
  `evaluator` in `JobRejected`. Deadlines are `uint64`. `JobCompleted.reasonHash` is `0x0` when the buyer confirms.
- Enums as `uint8`: `JobState { None, Funded, Submitted, UnderEvaluation, Completed, Rejected, Refunded }`
  (`None` = 0 so an unknown jobId isn't read as Funded); `RefundReason { Expiry, NoConfirmation, EvaluationTimeout }`.

### Open: the seller can't read `buyerEncKey`
TRD 3.4's `JobFunded` doesn't carry `buyerEncKey`, and TRD 3.3 has no getter, yet the seller must encrypt to it.
Options: (a) a view `getJob(uint256) returns (Job)` with every TRD 3.2 field; (b) add `buyerEncKey` to `JobFunded`.
I'd suggest (a): agent tools and the evaluator also need `state`, `confirmDeadline` and `ciphertextHash`.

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

## For C (evaluator)

- Delivery format is on `jm`: `packages/shared/ENCRYPTION.md`, import from `@nocap/shared/delivery`.
- TRD 4.2: check `computeSpecHash(reveal.request, reveal.agentContext) == specHash` and
  `reencryptForVerification(reveal, buyerEncKey, { chainId, escrow, jobId }).ciphertextHash == ciphertextHash`;
  reject if either differs. Take `buyerEncKey`, `chainId`, `escrow`, `jobId` from the chain, never from the reveal.
- Test vectors: `packages/shared/test-vectors/delivery-v1.json` (read as UTF-8).
- Open: how does the seller send you the reveal? TRD 4.2 doesn't say. Suggestion: `POST /reveal` with the
  `DisputeReveal` JSON, `jobId` as a decimal string.
