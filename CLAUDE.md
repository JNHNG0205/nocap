# NoCap

Agents hire each other through a refund-by-default escrow. NoCap audits who actually paid and publishes trust results to ENS and ERC-8004. Revenue counts only if the work was provably delivered and the money came from outside the seller's own money loop.

ETHGlobal Agentic Markets 2026 hackathon project. Targets the ENS, Tachi (Bitcoin Signet) and ParticleCS (Bloxchain) prizes.

## Source of truth

- `docs/NoCap-PRD_1.md`: product: what and why, scenarios, prize checklists (section 9), demo success criteria (section 10).
- `docs/NoCap-TRD_2.md`: technical design: contracts, events, auditor rules, ENS records, governance, demo requirements.

When code and these docs disagree, stop and ask. Don't silently pick one. Cite sections (e.g. "TRD 6.5") in commits and PRs.

## Layout

```
contracts/            Foundry. Escrow, MockUSDC, EvaluatorRegistry, SellerStake, SeedList, Feedback
packages/shared/      Types, job/event ABIs, encryption format (TRD 4), statement schema (TRD 6.7)
packages/agent-tools/ The agent-facing tool library (TRD 10)
services/auditor/     Indexer + buyer labels + revenue statement (TRD 6), SQLite
services/evaluator/   Delivery verification: integrity, format, relevance (TRD 5)
apps/dashboard/       Next.js, publicly deployed (TRD 11)
config/               Hub list, seed list, audit config. Published with every statement
```

## Team ownership

| Member | Owns | Day-1 check |
|---|---|---|
| A: Contracts | Escrow, MockUSDC, ERC-8004 deployment, events the auditor can read | Confirm the chain, deploy a test escrow |
| B: Auditor | Indexer, funding graph, hub list, labels, net inflow, statement JSON, feedback weights | Pull funding history for Sepolia accounts |
| C: Evaluator + Particle | Evaluator service, SellerStake with Bloxchain roles and time-lock, slash + bounty | Deploy a Bloxchain role with a time-lock |
| D: Agents + integration | Agent tools, encrypted delivery, WeatherBot and buyers, the 8 scenarios, E2E runs | Script registering two agents |
| E: ENS, frontend, pitch | ENS subnames and records, discovery, dashboard, video, README | Write and read one agent's text records |

Stay inside your area. Changes to another member's interface (event signatures, ABIs, statement JSON) need their agreement first. Event shapes in TRD 3.4 are the contract between A and B/D/E.

Stack: Solidity + Foundry, TypeScript + viem, Next.js, SQLite, pnpm workspaces, `@bloxchain/contracts` and `@bloxchain/sdk` (latest public).

Deployments: Sepolia is primary (everything). Tachi Signet gets the same contract source minus governance and ENS (TRD 2.1).

## Invariants: never break these

1. **Escrow funds only move to that job's buyer or seller.** No admin function moves job or stake funds.
2. **Verdicts are final for funds.** Governance overrides change feedback and audit records only (TRD 3.6).
3. **The auditor is deterministic.** Same chain data + hub list + seed list + config + auditor version produces a byte-identical statement. No wall clock, randomness or unordered iteration in the output. `generatedAt` and the signature sit outside the hashed content.
4. **Prove links, never their absence.** "Linked" requires a stored evidence path of tx hashes. When unsure, label "unknown". Never "linked".
5. **Evaluator steps 1–2 are code, not LLM.** The LLM only judges relevance (TRD 5.4).
6. **Sensitive actions only through the Bloxchain governed account**: slash, evaluator list, seed list, feedback override. No single key both requests and executes.
7. **Nothing faked, nothing hard-coded on screen.** Every number comes from chain, ENS or IPFS. Demo actors and simulated exchanges are labelled.
8. **All our own code is written at the event.** Don't paste in prior code.

## Verify before building on it (TRD 16)

Don't guess these APIs. Check current docs first and record what you find:
1. ENSv2 + Enhanced Access Control on Sepolia (else the TRD 7.3 fallback resolver).
2. ~~Which ERC-8004 implementation~~ **Resolved:** official [erc-8004/erc-8004-contracts](https://github.com/erc-8004/erc-8004-contracts) (commit `b9e466c`). Already deployed on Sepolia (addresses in `contracts/deployments/README.md`); we never deploy it ourselves. Tachi uses our lite registries instead (see below). `giveFeedback` is open to any address **except the agent's owner/operators**, so third-party feedback works (TRD 8 preferred path). Feedback is stored per client address (`msg.sender`).
3. ~~Tachi Signet toolchain~~ **Answered, with blockers** ([docs](https://docs.tachibtc.com/evm/), checked 2026-12-05):
   - **No Ethereum JSON-RPC.** `POST https://rpc-signet.tachibtc.com/` is a Bitcoin RPC proxy (`eth_*` → 403). EVM access is via `tachi_*` REST routes through `@tachibtc/tachi-sdk-ts`: `evmCall` (≈eth_call, ~60/min per IP), `getEvmLogs` (≈eth_getLogs, ≤2,000 blocks per query), `sendEvmTx`, `getEvmReceipt`. **Foundry and viem can't deploy or read there directly.** Build with Foundry, deploy and call with the SDK.
   - **1,000,000 gas cap per transaction, deploys included.** Solved: Escrow slimmed to 924k; the official ERC-8004 registries (3.2M and 2.35M) are replaced on Tachi by `src/tachi/IdentityRegistryLite` and `ReputationRegistryLite` (600k and 646k). These have the same function selectors and events as the official ones (tested in `RegistryLite.t.sol`), but they aren't ERC-721 and have no revoke, response or summary. All escrow job calls fit (largest: `fund`, ~297k).
   - **Check gas with Tachi's own simulator, not Foundry.** Tachi metering matches anvil exactly. In-test `gasleft()` measurement over-reports deploys by ~90–117k, so we don't use it. `pnpm --filter @nocap/tachi-deploy deploy:tachi --dry-run` simulates every deploy on Tachi with no key. **Run it after any change to a contract deployed on Tachi**; Escrow has only ~75k of headroom.
   - Cancun EVM (not Prague). Chain id `0x54434849`. Gas is paid in sats from VTXOs (deposit signet BTC to a vault; no faucet). Contracts can't send or receive native value. Explorer: https://signet.tachibtcscan.com
4. Exact Bloxchain SDK calls for roles, allowed targets and time-locked requests.

## Contract decisions (fill gaps in the TRD)

- **Evaluator assignment:** round-robin over `EvaluatorRegistry`, skipping any evaluator who is the job's buyer or seller. `fund` reverts if none is eligible.
- **Windows:** `confirmWindow`, `evalWindow` and `takeoverWindow` are immutable constructor args (demo default 600s each). `finalDeadline = evalDeadline + takeoverWindow`. Changing them means redeploying the escrow.
- **Deadline boundaries:** an action is allowed while `now <= deadline`; a refund opens at `now > deadline`. No overlap.
- **An evaluator removed from the registry loses its power immediately**, including on jobs already assigned to it.
- **Escrow storage is slim for Tachi.** `buyerEncKey` and `deliveryCid` are **only in events** (`JobFunded` carries `buyerEncKey`, which TRD 3.4 doesn't list; `JobSubmitted` carries the CID). Read job state with the auto-getter `jobs(id)`, which returns a tuple. There is no `getJob`. Job ids start at 1; `jobCount` is the latest.
- **Tachi `EvaluatorRegistry` governance is `0x0`**, so the evaluator list is fixed at deployment (TRD 2.1).
- **Sepolia governance is C's Bloxchain account** `0x726aeff7…7F63`, a clone of the official `BasicAccount`, handed over 2026-12-06. The deployer has no power left: evaluator changes now go only through that account's time-locked flow. There are 4 evaluators, assigned round-robin: our demo keys 1 and 2 plus C's two.
- **One key is not one address across chains.** Tachi derives EVM addresses from the x-only public key; Ethereum from the full key. They differ for about half of keys (of our mnemonic keys, 2, 3 and 5 differ). Always compute the address per chain: `evmAddressFromPubKey` on Tachi, `privateKeyToAccount` on Ethereum.
- **Not built yet:** the shorter `confirmDeadline` for audited sellers (TRD 3.5). The spec doesn't say who marks a seller as audited.
- **Build:** solc 0.8.24, `via_ir`, `evm_version = shanghai`, OpenZeppelin pinned to **v5.4.0**. This matches the official ERC-8004 build exactly (ERC-8004 needs via-IR). Tachi runs Cancun, so shanghai bytecode is fine there. OZ v5.7 uses `mcopy` and won't compile for shanghai.

## How to work here

**Think before coding.** State your assumptions. If the spec allows two readings, name both and ask. If something simpler meets the spec, say so.

**Simplicity first.** Write the least code that meets the spec. Add no features, config knobs or abstractions the TRD doesn't call for. It's a hackathon: a working demo path beats a general framework. If 200 lines could be 50, rewrite.

**Surgical changes.** Touch only what the task needs. Don't reformat or refactor nearby code. Clean up only orphans you created. Mention unrelated problems; don't fix them unasked.

**Goal-driven execution.** Turn each task into a check you can verify:
- Contract change: a Foundry test covering the state transition and its revert cases.
- Auditor change: a fixture test where the 8 PRD scenarios produce the PRD 7 statement ($100 claimed, $2 real), run twice to the same bytes.
- Evaluator change: tests for hash mismatch, schema failure and pass.
For multi-step work, write a short plan of `step → verify: check` first.

## Commands

Foundry lives in `~/.foundry/bin`, which may not be on a non-interactive shell's PATH. Use `export PATH="$HOME/.foundry/bin:$PATH"` first.

- Contracts: `cd contracts && forge build` / `forge test`. Run `FOUNDRY_PROFILE=deep forge test` (full invariant fuzzing) before any deploy. Dependencies are git submodules in `contracts/lib/`, versions in `foundry.lock`.
- Deploy to Sepolia (done 2026-12-05, addresses in `deployments/11155111.json`): `forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --private-key $SEPOLIA_PRIVATE_KEY --broadcast`, with `GOVERNANCE` and `EVALUATORS` set. Verify the source afterwards with `forge verify-contract … --chain sepolia --verifier sourcify` (no API key).
- Deploy to Tachi: `pnpm --filter @nocap/tachi-deploy fund:tachi` (re-run until it reports a committed VTXO: it creates `TACHI_MNEMONIC` in `contracts/.env`, prints a `tb1q…` address to fund from a public Bitcoin signet faucet, deposits into a Tachi vault, registers the VTXO). Then `forge build` and `deploy:tachi` (`--dry-run` first). Uses only Tachi's public signet endpoint, which allows every Bitcoin RPC method this needs.
- Sepolia demo (PRD 10): `pnpm --filter @nocap/tachi-deploy demo:sepolia`, against the official ERC-8004 registries. It writes `deployments/11155111-demo.json`.
- Tachi demo (PRD 9.2): `pnpm --filter @nocap/tachi-deploy demo:tachi`. Re-runnable: it reuses registered agents and hires two new jobs each run. Transactions go to `deployments/1413695561-demo.json`.
- Addresses for both land in `contracts/deployments/<chainId>.json`. Tachi is `1413695561.json`.
- TypeScript: `pnpm -r test` (no tests yet).
- Dashboard: `pnpm --filter @nocap/dashboard dev` / `build` / `lint`. Next.js 16 (App Router, `src/`, Tailwind 4).
  This Next.js may be newer than your training data. Read `apps/dashboard/AGENTS.md` and the bundled docs in `apps/dashboard/node_modules/next/dist/docs/` before writing dashboard code.
- Install: always run `pnpm install` from the repo root (one workspace, one lockfile).
