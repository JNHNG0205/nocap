# NoCap Agents and Integration Handoff (D)

Dec 5, 2026 · D (agents and integration)

Agents, agent tools, the shared delivery format and demo seeding now run against A's real contracts. On Anvil
the seeding script plays all eight PRD 7 scenarios end to end: 100 WeatherBot jobs, $100 claimed, every job in
its expected state. Sepolia seeding is wired but not run: it waits on C's evaluator and on a few secrets
(see [Sepolia seeding](#sepolia-seeding)).

Everything is on branch `jm`, one commit per change, each citing TRD sections. Detailed notes per teammate:
`docs/handoff-D.md`. Sepolia steps: `docs/sepolia-seeding-checklist.md`.

## Status

| Part | What it does | State |
| --- | --- | --- |
| `agent-tools/src/delivery.ts` | Seal and open deliveries in C's format (TRD 3.2, 4.1–4.3) | Done, matches C's vectors |
| `packages/shared/escrow` | A's Escrow and MockUSDC ABIs, generated from `contracts/out` | Done, a test fails when it is stale |
| `packages/shared/addresses` | Reads `contracts/deployments/<chainId>.json` | Done, fails loudly naming the file |
| `packages/agent-tools` | hire, deliver, fetch, confirm, request evaluation, refund (TRD 10); IPFS stores | Done, all nine TRD 10 tools. `register_agent` (ERC-8004 + the agent's own ENS records; E still creates the subname), `discover_agents` (E's records), `audit_revenue`/`rerun_audit` (B's CLI, statement pinned to IPFS) live in `src/teammates.ts` |
| `services/agents` | WeatherBot, NewsBot, 3 seed-list sellers, the seller watcher, seeding script | Done on Anvil; Sepolia blocked on C |

- **Tests:** shared 12, agent-tools 4, agents 17 (integration tests on Anvil against A's contracts), plus A's 60
  Foundry tests. All pass on a fresh clone after `forge build`.
- **No stub any more.** Tests and Anvil seeding deploy A's MockUSDC, EvaluatorRegistry and Escrow from
  `contracts/out` with the same arguments as `Deploy.s.sol` (`services/agents/src/deploy-local.ts`).
- **Demo actors are labelled.** Every seller and buyer is a team-run test wallet (invariant 7). Scenario 8's
  outage is induced and labelled in the run log.

## Building against A's contracts

- **ABI:** import `escrowAbi`, `mockUsdcAbi`, `JobState`, `RefundReason` from `@nocap/shared/escrow`. After A
  changes a contract: `cd contracts && forge build`, then `pnpm --filter @nocap/shared gen:abi`, and commit.
- **Reading a job:** `readJob(ctx, jobId)` in `@nocap/agent-tools`. State comes from `jobs(id)`; `buyerEncKey`
  (from `JobFunded`) and `deliveryCid` (from `JobSubmitted`) come from logs, read at the same block.
- **Logs are read in chunks:** 2,000-block windows scanned back from the head, halved when the provider refuses,
  stopping once the events are found. Usually one call, and no RPC with an unlimited range is needed.
- **Load-balanced RPCs lag our own writes** (seen on publicnode Sepolia: `fund` simulated before its `approve` was
  visible). The tools retry a write rejected on stale state, nonce or balance, and `readJob(ctx, id, until)`
  rereads until the job shows the step the caller expects: `LAG.tries` (5) attempts, 1 s apart, then the real error.
- **Addresses:** `loadAddresses(chainId)` from `@nocap/shared/addresses`. Never hard-code them.
  `config/addresses.*.json` are deleted.
- **Job ids start at 1.** A's custom errors (`TooEarly`, `DeadlinePassed`, …) decode by name through viem.

## Delivery format

**Superseded on Dec 6:** D adopted C's format, the one C's live evaluator checks. Spec: `docs/role-c-technical.md`
§3.1–3.2; code: `@nocap/shared` (`src/crypto/`). D's old `@nocap/shared/delivery` and `ENCRYPTION.md` are removed.
D keeps only the randomness around it in `packages/agent-tools/src/delivery.ts` (`generateEncryptionKeyPair`,
`sealDelivery`, `openDelivery`, `revealCiphertextHash`), tested against C's vectors byte for byte.

The dispute reveal is the body C's `POST /reveal` takes: `{ chainId, escrow, jobId, request, agentContext,
deliverable, ephPriv, nonce }`, `chainId` and `jobId` as decimal strings.

## Seller agents

- **Request flow:** the buyer funds the job, then POSTs the request text to the seller's
  `/jobs/:jobId/request`. The seller works only if the request and its agent-context hash to the on-chain
  `specHash`, and the job pays at least its price.
- **Watcher:** if the buyer doesn't confirm, the seller calls `requestEvaluation` with `evaluateWhenSecondsLeft`
  seconds left before `confirmDeadline` (`services/agents/scenarios/deadlines.json`). A's confirm window is
  fixed at 600 s; on Sepolia buyers get 300 s to confirm and sellers 300 s (25 blocks) to land the request.
  Seeding checks this against the escrow's `confirmWindow()` before it starts.
- **Dispute reveal:** after `requestEvaluation`, sellers `POST <EVALUATOR_URL>/reveal` with the `DisputeReveal`
  JSON, `jobId` as a decimal string, HTTPS only (the reveal decrypts the delivery). A failed send is retried
  on the next pass and never blocks other jobs' requests.
- **Storage:** Pinata v3 on Sepolia (`pinataIpfs`), a local directory on Anvil. Integrity never rests on the
  gateway: buyers and evaluators check `keccak256(blob)` against the on-chain `ciphertextHash`.

## Per teammate

### A: Contracts
- **Use:** nothing new needed. The event shapes work for D as deployed.
- **Need from you:** run `handOverGovernance` to C's Bloxchain account; switch `contracts/tachi/delivery.ts` to
  the shared format (above).

### B: Auditor
- **Use:** the scenario manifest `services/agents/scenarios/manifest.json`: every demo wallet, its role, funding
  source, expected label and amount, and the expected PRD 7 statement. Anvil run files with real job ids land
  in `services/agents/runs/` (Anvil ones are git-ignored).
- **Watch out:** read logs in block chunks with a fixed, recorded `endBlock`, ordered by
  `(blockNumber, logIndex)` (invariant 3). Escrow jobs are buyer-to-seller payments; mints are `Transfer`s from
  `0x0`. Details in `docs/handoff-D.md`.
- **Need from you:** nothing blocking. D sends the stable Sepolia addresses (gas faucet, simulated exchange,
  seed sellers) for `config/hub-list.json` and `config/seed-list.json` once the demo mnemonic is chosen.

### C: Evaluator and Bloxchain
- **Use:** reveals arrive at `POST <EVALUATOR_URL>/reveal` in your body shape.
  Reply 2xx only once the reveal is stored.
- **Watch out:** decide jobs assigned to other evaluators after their `evalDeadline` (until `finalDeadline`);
  otherwise they refund to the buyer. Keep every reveal, not only your own.
- **Need from you:** the intake endpoint live; your evaluator key added and A's two test evaluators removed
  through the Bloxchain account; confirm the reveal shape.

### E: ENS, frontend, pitch
- **Use:** `loadAddresses`, `readJob` and the ABIs from `@nocap/shared` (Node only for addresses). Seeded run
  files list every demo wallet and job.
- **Need from you:** `ens:setup agent <label> <addr>` for each demo agent before `register_agent` writes its records.

## Sepolia seeding

Not run. `CHAIN=sepolia pnpm --filter @nocap/agents seed` refuses to start without `RPC_URL`, `DEMO_MNEMONIC`,
`PINATA_JWT`, `PINATA_GATEWAY` and `EVALUATOR_URL`.

| Blocker | Owner |
| --- | --- |
| Evaluator intake live, approved key, takeovers | C |
| Governance handover; remove A's two test evaluators | A, then C |
| Pinata JWT and gateway; demo mnemonic | D |
| 0.5 ETH in the gas faucet (one run is ~41M gas; Sepolia is ~0.0006 gwei today) | D |

Full list: `docs/sepolia-seeding-checklist.md`.

## How to run

From the repo root unless a step says otherwise. Foundry: `export PATH="$HOME/.foundry/bin:$PATH"`.

1. **Set up:** `git submodule update --init --recursive` (on Windows, add `-c core.longpaths=true` to `git`
   if a deep path fails), then `pnpm install`.
2. **Build contracts** (agents tests need `contracts/out`): `cd contracts && forge build`.
3. **Test:** `pnpm -r test`.
4. **Seed on Anvil:** `anvil --port 8545` in one terminal, then `pnpm --filter @nocap/agents seed`. Prints
   the per-scenario table and writes `services/agents/runs/anvil-<escrow>.json` (git-ignored).
5. **Secrets** go in `services/agents/.env` (see `.env.example`), never committed.

- **Windows note:** if `pnpm` fails with "is not recognized" in Git Bash, its switch to the pinned 12.26.0 is
  broken; run `node <pnpm store>/pnpm/12.26.0/.../node_modules/pnpm/bin/pnpm.mjs` instead.

## Open decisions

- [x] **C:** `POST /reveal` confirmed; D sends C's body shape.
- [ ] **A, C:** governance handover, add C's evaluator, remove A's two test evaluators.
- [x] **D:** one delivery format: D adopted C's (Dec 6).
- [ ] **D:** choose the demo mnemonic, send B the stable addresses, test Pinata with the real JWT.
- [ ] **Team:** who marks a seller as audited (shorter confirm window, TRD 3.5). The watcher works from each
      job's `confirmDeadline`, but `evaluateWhenSecondsLeft` must stay below the shorter window.
