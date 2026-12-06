# Auditor handoff (B)

What the auditor (`services/auditor`, TRD 6, 7.3, 8) gives the team, and what it still needs.

## Status

| Part | State |
|---|---|
| Indexer (Etherscan v2, SQLite, bounded by `toBlock`) | Done. Escrow and MockUSDC logs, native transfers within `maxHops`, account age, ERC-8004 identities and feedback, governance overrides |
| Labels (TRD 6.5 rules 1–6), seller group (6.2), net inflow and per-buyer cap (6.6) | Done. D's manifest replays to D's expected PRD 7 statement ($100 claimed → $2 real), byte-identical |
| ENSIP-28 owned accounts (6.2) | Done, verified as the spec says (EIP-712 consent, expiry, ERC-1271). Read at the audited block |
| Reputation (TRD 8) | Done. Feedback counts only with `tag2 = job-<id>` from the client who paid that settled job; weighted by label; governance overrides replace the outcome |
| Statement (6.7), rerun (6.8), publish (7.3) | Done. Sign, CID, ENS audit records. Live Sepolia rerun: MATCH |
| Tachi Signet (TRD 2.1, PRD 9.2) | Done. Same audit through Tachi's own routes (`/tachi_evmLogs`, `evmCall`, `/tachi_block`). Live audit of the Tachi WeatherBot: 2 claimed, 1 refunded, 1 unverified, both ERC-8004 feedback entries counted; rerun MATCH |

## Commands

From the repo root, with `services/auditor/.env` (never committed): `ETHERSCAN_API_KEY`, `AUDITOR_PRIVATE_KEY`,
`SEPOLIA_RPC_URL`.

```
pnpm --filter @nocap/auditor audit <seller> [--chain 11155111] [--to-block N] [--ens name.nocap.eth]
pnpm --filter @nocap/auditor rerun <statement.json>          # MATCH / MISMATCH, plus the signer
pnpm --filter @nocap/auditor publish:statement <statement.json>  # sign, CID, ENS audit records
pnpm --filter @nocap/auditor seed-hash                       # value for SeedList.update
```

Without `AUDITOR_PRIVATE_KEY`, `publish` computes everything and simulates the ENS write from `AUDITOR_ADDRESS`,
sending nothing. The auditor key stays with B.

**Tachi:** `audit <seller> --chain 1413695561` (no Etherscan key or `--ens`). There are no native transfers on
Tachi (gas is paid in sats), so the funding graph is MockUSDC only, and an account's first seen time is its
earliest MockUSDC transfer. Both can only push a buyer towards "unknown". `publish` signs and gives the CID
but writes no ENS record (ENS is Sepolia only); pin the file to publish it.

## For each teammate

### D: agents and integration
- **Use:** `audit_revenue` and `rerun_audit` can rely on two output lines: `written <file>` (audit) and `cid <cid>`
  (publish). B will tell D before changing either.
- **Need from you (blocking):** the Sepolia addresses of the stable wallets once `DEMO_MNEMONIC` is chosen:
  `gas-faucet` and `sim-exchange` (hub list), `seed-1..3` (seed list), `weatherbot` and `newsbot`. Commit
  `services/agents/runs/sepolia-<escrow>.json` after seeding.
- **Check:** with the real Pinata JWT, run `audit_revenue` on WeatherBot once and confirm that the pinned CID
  matches the auditor's (CIDv1, raw, sha256).
- **Optional:** pin before `publish`, so ENS never points to a file that isn't pinned yet.

### E: ENS and dashboard
- **Need from you (blocking):** `ens:setup` with `AUDITOR_ADDRESS=0x9179bbACE03cEAE7c4B0fA41Aa6eF2C969047a10`,
  so the auditor can write `real-customers`, `audited-profit` and `audit-link`. Also confirm WeatherBot's
  name (`weatherbot.nocap.eth`?).
- **Use:** `audit-link` is `ipfs://<cid>` of the statement JSON. Its type is `Statement` in
  `packages/shared/src/statement.ts`; `statementHash` = keccak256 of `canonicalJson` of everything except
  `statementHash`, `generatedAt` and `auditorSignature`. The signature is EIP-191 over the raw hash.
- **New optional fields:** `reputation.entries[].overrideTx` (governance override) and `declaredAccounts`
  (verified ENSIP-28 accounts). Both are absent when there is nothing to show.
- **Show:** hub types, so `simulated-exchange` and `demo-gas-faucet` are visibly labelled (invariant 7).

### C: evaluator and governance
- **Need from you (after B commits the seed list):** `seed-hash`, then `SeedList.update(hash)` through the
  governance account. Until then the auditor warns that the seed list is not anchored. After that, it refuses
  any seed list that doesn't match.
- **Use:** `Feedback.overrideOutcome` takes effect in the next statement. The auditor checks that
  `Feedback.escrow()` is our Escrow.

### A: contracts
- **Optional:** add `identityRegistry` and `reputationRegistry` to `deployments/11155111.json`. For now the
  auditor reads them from `11155111-demo.json`.

## Dependencies

### What B needs from the team

| # | From | What | Blocks | State |
|---|---|---|---|---|
| 1 | D | Sepolia addresses of `gas-faucet`, `sim-exchange`, `seed-1..3`, `weatherbot`, `newsbot` (from `DEMO_MNEMONIC`) | Hub list, seed list, every real audit | **Blocking** |
| 2 | D | Sepolia seeding run (the 8 scenarios) and its run file `services/agents/runs/sepolia-<escrow>.json` | The PRD 7 statement on Sepolia | Blocking, after 1 |
| 3 | E | `ens:setup` with `AUDITOR_ADDRESS=0x9179bbACE03cEAE7c4B0fA41Aa6eF2C969047a10` | `publish` (ENS audit records) | **Done.** `ens:setup` was run with this auditor address (it is the `AUDITOR_ADDRESS` in E's `.env.ens`). `ens:setup acl` (2026-12-06, simulated, `audited-profit`) on both `weatherbot` and `newsbot`: the agent's write reverts with `EACUnauthorizedAccountRoles`, the auditor's is allowed. `real-customers` and `audit-link` were not checked individually |
| 4 | E | WeatherBot's ENS name (`weatherbot.nocap.eth`?) | `--ens`, ENSIP-28 accounts, `publish` | **Done.** `weatherbot.nocap.eth` and `newsbot.nocap.eth` resolve on Sepolia; `agent-context`, `nocap.refund-terms` and `nocap.enc-pubkey` are written (D registered both agents, #12088 and #12089). The ENSIP-25 registration link is written too. Endpoints are not (they need a real URL). The ENSIP-28 owned-accounts and ENSIP-31 records are not checked |
| 5 | C | `SeedList.update(seed-hash)` through governance | Seed list anchored (warning until then) | After B commits the seed list |
| 6 | D | Real-Pinata `audit_revenue` run: pinned CID = auditor CID | Confidence that `audit-link` resolves | Check |
| 7 | A | `identityRegistry`, `reputationRegistry` in `deployments/11155111.json` | Nothing (fallback: `11155111-demo.json`) | Optional |
| 8 | D / A | Tachi demo jobs for the PRD 9.2 story (one approved, one rejected exist already); Tachi WeatherBot's address if it changes | Tachi statement | Have one |
| 9 | E | Where the dashboard shows the Tachi statement (no ENS on Tachi: by CID) | Tachi on the dashboard | **Done.** `/statements/<cid>` shows any statement by CID, with the Tachi explorer links. The dashboard home has a CID box. B needs to give E a pinned Tachi statement CID to try it on |

### What the team needs from B

| # | For | What | State |
|---|---|---|---|
| 1 | E | Auditor address for `ens:setup`: `0x9179bbACE03cEAE7c4B0fA41Aa6eF2C969047a10` | Given |
| 2 | E | Statement format: `Statement` in `packages/shared/src/statement.ts`; `audit-link` = `ipfs://<cid>`; new optional `overrideTx`, `declaredAccounts` | Given |
| 3 | E | Published WeatherBot statement on IPFS and ENS, for the dashboard | After D 1–2, E 3–4 |
| 4 | D | Stable CLI output for `audit_revenue` / `rerun_audit`: `written <file>`, `cid <cid>`, `MATCH` | Given |
| 5 | C | Committed `config/seed-list.json`, so `seed-hash` gives the value to anchor | After D 1 |
| 6 | All | Hub list with D's faucet and simulated exchange, labelled for the dashboard | After D 1 |

### B's own setup

- [x] Fund the auditor `0x9179…7a10` with ~0.05 Sepolia ETH (ENS writes).
- [x] Add `SEPOLIA_RPC_URL` to `services/auditor/.env` (ENS reads at past blocks).
- [ ] Back up `AUDITOR_PRIVATE_KEY`. It never leaves B's machine; others simulate with `AUDITOR_ADDRESS`.

### Order

D addresses → B hub list + seed list → C anchors seed list · E `ens:setup` → D seeds Sepolia →
B audits WeatherBot, publishes, reruns (PRD 10) → E shows it on the dashboard.
