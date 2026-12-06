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

## Open

- [ ] D's addresses → B fills in `config/hub-list.json` and `config/seed-list.json` → C anchors the seed list.
- [ ] E's `ens:setup` with the auditor address; fund the auditor with ~0.05 Sepolia ETH.
- [ ] Full Sepolia audit of WeatherBot after seeding, then publish, then rerun (PRD 10).
- [ ] Team: audit the Tachi deployment too, or only Sepolia? The indexer uses Etherscan, so Tachi needs a
      `tachi_*` log reader.
