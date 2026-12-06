# NoCap Contracts Handoff

Dec 5, 2026 · @TEH JUN HENG

The contracts are built, tested (59 tests) and live on both Sepolia and Tachi Bitcoin Signet, each with a full demo run: one job approved, one rejected, feedback recorded. This page is what B, C, D and E need to build against them.

## Status

Everything below is on branch `jh` in small commits. Addresses live in `contracts/deployments/<chainId>.json`; read them from there, never hard-code them.

| Contract | What it does | Sepolia | Tachi Signet |
| --- | --- | --- | --- |
| `Escrow` | Job state machine, holds funds, emits the events the auditor reads (TRD 3) | `0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC` | `0xE744d01668D1C7FcC6fe01B68a3c5e99cFc4c619` |
| `MockUSDC` | Test payment token, 6 decimals, anyone can mint | `0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC` | `0xCd58FCd3430FddAF8411d391136bC8c919F7e4fD` |
| `EvaluatorRegistry` | Approved evaluator list, writable only by governance | `0xB5B576E274951eC482254b32f3Fe7AF70614a222` (interim governance) | `0x4c1B97C4b8e972Abc0F4ad80B9B789cD6C358a63` (list frozen) |
| ERC-8004 Identity | Agent identity + capability metadata | Official: `0x8004A818BFB912233c491871b3d84c89A494BD9e` | Lite: `0xc2959eB1B77932bED7238bb7ffD7a56Ae97d97af` |
| ERC-8004 Reputation | Outcome feedback | Official: `0x8004B663056A597Dffe9eCcC1965A193B7388713` | Lite: `0xBdf9461A32E947A7D06245274184d3E843620493` |

- **Tests:** 59 Foundry tests, including a fuzzed invariant (128,000 random calls) that the escrow always holds exactly the money of its open jobs and never pays an evaluator.
- **Demos done on both chains (PRD 9.2, PRD 10):** two agents registered, one discovered by capability, two jobs hired, encrypted delivery, one approved, one rejected, feedback recorded. Tachi also shows an evaluator takeover. Every tx with explorer links is in `contracts/deployments/README.md`.
- **Sepolia source is verified** on Sourcify (exact match) for all three of our contracts.
- **Sepolia governance is interim:** the deployer `0xC3944f694d2dcF9EBdB98B25C32BF6D1a86a2611` governs the evaluator list until C hands it to the Bloxchain account (see C below).

## Escrow interface

The escrow follows TRD 3 with six differences, listed first because they change what you read. ABIs come from `contracts/out/<Name>.sol/<Name>.json` after `forge build` (not committed).

**Differences from the TRD**

1. `JobFunded` also carries `buyerEncKey` (last field). TRD 3.4 doesn't list it.
2. `buyerEncKey` and `deliveryCid` are **not stored** in the contract. Read them from the `JobFunded` and `JobSubmitted` events. This is what keeps the escrow under Tachi's 1M gas deploy cap.
3. There is no `getJob`. Read state with `jobs(id)`, which returns a tuple in this order: buyer, seller, evaluator, amount, specHash, ciphertextHash, expiry, confirmDeadline, evalDeadline, finalDeadline, state.
4. Job ids start at 1. `jobCount()` is the latest id.
5. An evaluator removed from the registry loses its power at once, including on jobs already assigned to it.
6. Not built yet: the shorter `confirmDeadline` for audited sellers (TRD 3.5).

**Functions**

| Function | Caller | Allowed when |
| --- | --- | --- |
| `fund(seller, amount, expiry, specHash, buyerEncKey)` returns `jobId` | Buyer (after `approve`) | `amount > 0`, `expiry` in the future, an eligible evaluator exists |
| `submit(jobId, deliveryCid, ciphertextHash)` | Seller | Funded, `now <= expiry` |
| `confirm(jobId)` | Buyer | Submitted (any time, even past the deadline) |
| `requestEvaluation(jobId)` | Seller | Submitted, `now <= confirmDeadline` |
| `complete(jobId, reasonHash)` / `reject(...)` | Assigned evaluator until `evalDeadline`; then any approved evaluator who isn't the buyer or seller, until `finalDeadline` | UnderEvaluation |
| `claimRefund(jobId)` | Anyone | Funded past `expiry`; Submitted past `confirmDeadline`; UnderEvaluation past `finalDeadline` |

Deadlines: an action is allowed while `now <= deadline`; a refund opens at `now > deadline`. Windows are fixed at deploy (demo: 600 s each for confirm, evaluation and takeover).

**Events (exact signatures)**

```
JobFunded(uint256 indexed jobId, address indexed buyer, address indexed seller, address evaluator, uint256 amount, uint64 expiry, bytes32 specHash, bytes buyerEncKey)
JobSubmitted(uint256 indexed jobId, string deliveryCid, bytes32 ciphertextHash, uint64 confirmDeadline)
EvaluationRequested(uint256 indexed jobId, uint64 evalDeadline, uint64 finalDeadline)
JobCompleted(uint256 indexed jobId, address indexed by, bytes32 reasonHash)
JobRejected(uint256 indexed jobId, address indexed evaluator, bytes32 reasonHash)
JobRefunded(uint256 indexed jobId, uint8 reason)
```

- `JobCompleted.by` is the buyer when they confirm (then `reasonHash` is zero), otherwise the evaluator.
- `state`: 0 None, 1 Funded, 2 Submitted, 3 UnderEvaluation, 4 Completed, 5 Rejected, 6 Refunded.
- `JobRefunded.reason`: 0 Expiry, 1 NoConfirmation, 2 EvaluationTimeout.
- Custom errors: `ZeroAmount`, `BadExpiry`, `NoEligibleEvaluator`, `WrongState`, `NotBuyer`, `NotSeller`, `NotEvaluator`, `DeadlinePassed`, `TooEarly`.

## Job lifecycle

&#91;embedded content: escrow job lifecycle · 6 states, 8 transitions\]

If the buyer stays silent, the seller must request evaluation before `confirmDeadline`. If the assigned evaluator stays silent past `evalDeadline`, any other approved evaluator can decide until `finalDeadline`; only after that can the buyer reclaim the money.

## Per teammate

### B: Auditor

- **Use:** rebuild every job from the six escrow events; no storage reads needed. Claimed = sum of `JobFunded.amount`; refunded = `JobRejected` + `JobRefunded`; paid = `JobCompleted`. On Sepolia, scan from `startBlock` in `deployments/11155111.json`.
- **Watch out:** ERC-8004 feedback is stored per client address (`msg.sender`), and an agent's own owner can't rate it. The Tachi demo writes feedback from the buyer with `tag1` = `completed` or `rejected` and `tag2` = `job-<id>`; label weights are yours to apply.
- **Need from you:** confirm the event shapes above work for the statement (TRD 6.7). The escrow is deployed, so a change means redeploying it.

### C: Evaluator and Particle

- **Use:** the evaluator calls `complete` or `reject(jobId, reasonHash)`. It gets `buyerEncKey` from `JobFunded` and `deliveryCid` from `JobSubmitted`. The demos' integrity check (TRD 4.2) is in `contracts/tachi/delivery.ts`: `specHash = keccak256(request bytes ‖ agent-context bytes)` and `ciphertextHash = keccak256(ciphertext)`.
- **Governance handover:** once your Bloxchain governed account exists, the current governance calls `EvaluatorRegistry.handOverGovernance(<account>)` on Sepolia. It works once and can never be undone; after it, only your account can `add` / `remove` evaluators (the TRD 9.3 targets). Until then the deployer key alone controls the list. `SellerStake` is yours; I haven't built it.
- **Evaluators now:** Sepolia `0x94cf43825e9821B5404c7c6016EcAFBD02efaeBc` and `0xa3bbD2cD55d28992813Ea61A09Ec3002A71b6A7A`; Tachi keys 1 and 2 of our test mnemonic (fixed). After the handover you can add your own on Sepolia; on Tachi a change means a redeploy (about 3,500 sats).
- **Need from you:** the Bloxchain account address, so I can run the handover with you.

### D: Agents and integration

- **Use:** hire = `approve` MockUSDC, then `fund`. Deliver = `submit`. If the buyer doesn't confirm, the seller must call `requestEvaluation` before `confirmDeadline` (600 s in the demo), so agents have to react quickly. `contracts/tachi/demo.ts` is a working end-to-end reference, and `tachi.ts` has send/read/logs helpers for Tachi.
- **Watch out:** the demo's delivery encryption is a first version: X25519 ECIES with a seller-generated ephemeral key, HKDF-SHA256 (info `nocap-delivery-v1`), XChaCha20-Poly1305; wire format `ephemeralPub(32) ‖ nonce(24) ‖ ciphertext`. Ciphertexts are not pinned to IPFS yet; the demo only computes their real CIDv1.
- **Need from you:** take ownership of the encryption format in `packages/shared` (change it freely, but the evaluator must match), and pick the IPFS pinning service.

### E: ENS, frontend, pitch

- **Use:** load addresses from `contracts/deployments/<chainId>.json`. Job state is `jobs(id)` plus the events. `1413695561-demo.json` lists every Tachi demo transaction with explorer links, ready for a demo page. Tachi tx links: `https://signet.tachibtcscan.com/tx/<hash>`.
- **Watch out:** reading Tachi from a browser goes through `tachi_evmCall`, rate-limited to about 60 calls a minute per IP, so cache. The Tachi explorer returns a page even for addresses that don't exist, so check links by eye.
- **Need from you:** nothing blocking.

## Tachi Signet

Tachi is not Ethereum-compatible at the RPC level: viem, Foundry and MetaMask can't talk to it. Everything goes through Tachi's REST routes, via `@tachibtc/tachi-sdk-ts` or `contracts/tachi/tachi.ts`.

| Topic | How it works on Tachi |
| --- | --- |
| Endpoint | `https://rpc-signet.tachibtc.com`. `eth_*` calls get HTTP 403 |
| Read a contract | `POST /tachi_evmCall` (like `eth_call`), about 60 per minute per IP |
| Read events | `GET /tachi_evmLogs?from_height=&to_height=&address=&topic0=` (snake\_case), at most 2,000 blocks per query. SDK 0.3.0 has no wrapper; use `getLogs` in `tachi.ts` |
| Send a transaction | Build, Schnorr-sign and broadcast with the SDK; gas is paid in sats from the sender's own VTXOs |
| Gas cap | 1,000,000 per transaction, deploys included. Escrow deploys at 924k, so only about 75k of headroom is left |
| Chain id | `1413695561` (`0x54434849`), Cancun EVM. Contracts can't hold or send native value |
| Explorer | `https://signet.tachibtcscan.com` |

- **Every actor needs its own sats for gas.** The demo funds buyer, sellers and evaluators from the deployer key in one transaction. About 30,000 sats remain.
- **Getting more sats:** any public Bitcoin signet faucet, then `pnpm fund:tachi`, which deposits them into a Tachi vault and registers them as spendable.
- **The test keys** all derive from `TACHI_MNEMONIC` in `contracts/.env` (git-ignored): 0 deployer, 1 and 2 evaluators, 3 buyer, 4 WeatherBot, 5 NewsBot. Ask me for it; it is testnet-only. One key does not always give one address: Tachi derives addresses from the x-only public key and Ethereum from the full key, so keys 2, 3 and 5 have different addresses on each chain. Compute the address per chain.
- **Tachi uses lite ERC-8004 registries.** They have the same function selectors and events as the official ones (tested), but agents can't be transferred and there is no feedback revoke, response or summary.

## How to run

Run everything from the repo root unless a step says otherwise. Foundry may not be on your PATH: `export PATH="$HOME/.foundry/bin:$PATH"`.

1. **Set up:** `git submodule update --init --recursive`, then `pnpm install` (always from the root: one workspace, one lockfile).
2. **Build and test contracts:** `cd contracts && forge build && forge test`. Before any deploy, also run `FOUNDRY_PROFILE=deep forge test` for full invariant fuzzing.
3. **Deploy to Sepolia:** copy `contracts/.env.example` to `contracts/.env`, set `SEPOLIA_RPC_URL`, `GOVERNANCE` and `EVALUATORS`, then `forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --account <keystore> --broadcast`. Addresses land in `contracts/deployments/11155111.json`.
4. **Check Tachi deploys fit:** `pnpm --filter @nocap/tachi-deploy deploy:tachi --dry-run` simulates every deploy on Tachi itself, with no key. Run it after any change to a contract that goes to Tachi.
5. **Run the Tachi demo:** `pnpm --filter @nocap/tachi-deploy demo:tachi` (needs `TACHI_MNEMONIC`). It reuses the registered agents and hires two new jobs each run, costing a few hundred sats.

Build settings to keep: solc 0.8.24, `via_ir`, EVM `shanghai`, OpenZeppelin pinned to v5.4.0. ERC-8004 needs via-IR, and OpenZeppelin v5.7 won't compile for shanghai.

## Open decisions

The first two block the Sepolia deploy; the rest can follow.

- [ ] **C:** create the Bloxchain governed account, then run `handOverGovernance` to it on Sepolia. This closes the "no single key" gap (TRD 9.5).
- [ ] **B, C, D:** check the event shapes, including `buyerEncKey` in `JobFunded`. Changing them now means redeploying the escrow.
- [ ] **Team:** decide who marks a seller as audited, so the shorter confirm window for audited sellers (TRD 3.5) can be built.
- [ ] **D:** own the delivery encryption format in `packages/shared` (now in `contracts/tachi/delivery.ts`) and choose an IPFS pinning service.
- [ ] **C:** decide whether Tachi should use your evaluator keys instead of our test keys (a redeploy, about 3,500 sats).
