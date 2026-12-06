# Sepolia seeding checklist (D)

Not started. D's side is wired: `CHAIN=sepolia pnpm --filter @nocap/agents seed` refuses to start without
`RPC_URL`, `DEMO_MNEMONIC`, `PINATA_JWT`, `PINATA_GATEWAY` and `EVALUATOR_URL`. Don't set them until every
item below is done. Anvil runs the same script against A's real contracts today (100 WeatherBot jobs, $100 claimed).

## 1. C's evaluator live, with an approved key

- [ ] **Intake endpoint (C).** After `requestEvaluation`, sellers `POST <EVALUATOR_URL>/reveal` with the
      `DisputeReveal` JSON, `jobId` as a decimal string (`postReveal` in `services/agents/src/seller.ts`; TRD 4.2
      leaves the transport open). HTTPS only: the reveal decrypts the delivery. A non-2xx reply is retried on
      the next watcher pass, so C should reply 2xx only once the reveal is stored.
- [ ] **Key approved in A's `EvaluatorRegistry`** (`0xB5B576E274951eC482254b32f3Fe7AF70614a222`). Until the
      Bloxchain handover, only the interim governance `0xC3944f…2611` (A) can `add` it; after it, only C's
      governed account (TRD 9.3).
- [ ] **Remove A's two test evaluators through the Bloxchain account before seeding**
      (`0x94cf43825e9821B5404c7c6016EcAFBD02efaeBc`, `0xa3bbD2cD55d28992813Ea61A09Ec3002A71b6A7A`). The escrow
      assigns evaluators round-robin, so while they stay approved next to C's, about two thirds of the 8 disputed
      jobs go to keys nobody runs. Order: `handOverGovernance` to the Bloxchain account (A runs it once), then
      `add(C's key)`, then `remove` both test keys, all as governed requests (TRD 9.3, 9.5). If those requests are
      time-locked, start them early enough. Check with `count()` and `isApproved` that only C's key is left.
- [ ] **C's evaluator takes over expired assignments.** After `evalDeadline` (600 s after `requestEvaluation`)
      and up to `finalDeadline` (600 s more), any approved evaluator that isn't the buyer or seller may decide
      a job assigned to someone else (TRD 3.3; A's `_checkEvaluator`). C's evaluator must keep every reveal it
      receives and decide any `UnderEvaluation` job assigned to another key once `block.timestamp > evalDeadline`.
      This is the safety net if an assigned evaluator is removed or down: removal takes effect at once, even on
      jobs already assigned, and jobs nobody decides refund to the buyer after `finalDeadline`, which breaks
      scenarios 6 and 7.
- [ ] **Evaluator gas.** C's key needs Sepolia ETH for 8 verdicts (about 65k gas each, 0.5M total).
- [ ] **Verdicts match PRD 7:** scenarios 6 and 7 (6 jobs) complete, scenario 8 (2 jobs, data source down)
      rejected. On Anvil the stand-in gets this from integrity plus required output keys; C's evaluator must
      reach the same verdicts.

## 2. Pinata

- [ ] `PINATA_JWT` with the `org:files:write` scope, and `PINATA_GATEWAY` (the account's dedicated gateway).
      The ciphertexts for 116 jobs are pinned, a few KB each.
- [ ] The evaluator and buyers read the same CIDs through the gateway: check its rate limit covers about
      120 reads in a few minutes.

## 3. Sepolia ETH for the demo wallets

Measured on Anvil against A's escrow, one full run is 382 transactions from 21 wallets plus 21 gas transfers
from the faucet, about **41M gas** (fund 223k each × 116, submit 62k × 116, confirm 50k × 108, the rest small).
Biggest senders: WeatherBot 131 txs, scenario 2 buyer 81, each scenario 3 buyer 21, NewsBot 32.

The faucet is the only ETH source: the script sends each wallet `txs × 400k gas × 2 × gasPrice` first,
which reserves about **306M gas** worth at the gas price of the moment.

| Sepolia gas price | Actual burn | Faucet must hold (reserve) |
|---|---|---|
| 0.0006 gwei (5 Dec 2026) | ~0.00003 ETH | ~0.0002 ETH |
| 1 gwei | ~0.04 ETH | ~0.31 ETH |
| 10 gwei (spike) | ~0.41 ETH | ~3.1 ETH |

- [ ] Fund `gas-faucet` (index 0 of `DEMO_MNEMONIC`) with **0.5 ETH**. That covers the reserve up to about
      1.5 gwei. If gas is higher, the run stops at the gas step, before any job exists; wait or add ETH.
- [ ] `DEMO_MNEMONIC` set in `services/agents/.env` (never committed). Buyers are fresh keys each run.

## 4. A's addresses and RPC

- [ ] Addresses come from `contracts/deployments/11155111.json` (Escrow `0x303C…07cC`, MockUSDC
      `0x408A…eeC`, `startBlock` 12275646). Nothing to copy: `@nocap/shared/addresses` reads it.
      A redeploy only needs that file updated.
- [ ] `RPC_URL` for Sepolia. Agents read `JobFunded` / `JobSubmitted` in 2,000-block windows, halved when the
      provider refuses, so a block-range cap is fine; only rate limits matter (the watchers poll every 12 s).
- [ ] Escrow windows: A's 600 s confirm window is fixed. `scenarios/deadlines.json` gives buyers 300 s to
      confirm and sellers 300 s to request evaluation; seeding checks this against `confirmWindow()`.

## 5. Then, for B and E

- [ ] Send B the stable Sepolia addresses (gas faucet, simulated exchange, seed sellers) for
      `config/hub-list.json` and `config/seed-list.json`, before the auditor runs.
- [ ] Commit the run file `services/agents/runs/sepolia-<escrow>.json` (public addresses only).
