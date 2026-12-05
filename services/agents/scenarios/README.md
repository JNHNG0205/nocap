# Demo scenario manifest (PRD 7)

`manifest.json` lists every demo wallet and every action that produces WeatherBot's PRD 7 statement.
The seeding script runs `steps` in order. B uses `wallets` and `expected` as the auditor's fixture.
All wallets are team-run test actors and must be labelled as such (CLAUDE.md invariant 7, TRD 12.3).

## WeatherBot's statement

| # | Buyer(s) | USDC from | Jobs (×$1) | Buyer behaviour | Expected label | Line | $ |
|---|---|---|---|---|---|---|---|
| 1 | s1-buyer | sim-exchange | 1 (after 3 seed jobs) | confirms | independent (6.5 step 4) | real | 1 |
| 2 | s2-buyer | **weatherbot** | 40 | confirms | linked, 1 hop (6.5 step 1) | self-paid | 40 |
| 3 | s3-buyer-1..4 | sim-exchange | 4 × 10 | confirm | unknown | unverified | 40 |
| 4 | newsbot | mint | 10 | confirms; then WeatherBot buys 10 back | linked, tight loop (6.5 step 2) | swapped | 10 |
| 5 | s5-buyer | sim-exchange | 1 | confirms | unknown | unverified | 1 |
| 6 | s6-buyer | sim-exchange | 1 (after 3 seed jobs) | **never confirms**; evaluation passes | independent (6.5 step 4) | real | 1 |
| 7 | s7-buyer-1..5 | rival | 5 × 1 | **never confirm**; evaluations pass | unknown | unverified | 5 |
| 8 | s8-buyer | sim-exchange | 2, data source down | never confirms; evaluations fail | (any) | refunded | 2 |

Claimed 1+40+40+10+1+1+5+2 = **$100**. Refunded **2**, self-paid **40**, swapped **10**,
unverified 40+1+5 = **46**, real 1+1 = **2**, independent buyers **2** (no per-buyer cap below 10).

## Funding rules

- **Gas:** every wallet gets its gas from `gas-faucet` only, which B lists in the hub list as `faucet`.
  Shared gas funding never creates a link.
- **USDC:** minted (a `Transfer` from `0x0`, treated as a hub) only into `sim-exchange`, `weatherbot`,
  `newsbot` and `rival`. Every buyer's USDC comes from exactly one wallet, listed in `usdcFrom`.
- **Scenario 2's link is deliberate:** `weatherbot` transfers 40 USDC straight to `s2-buyer`.
- **Scenarios 1, 3, 5, 6, 8** are funded from `sim-exchange`, listed as a `simulated-exchange` hub.
- **Scenario 7** is funded from `rival`, a new non-hub wallet outside WeatherBot's group, so it stays unknown.

## Ordering rules

- Scenario 1 and 6 buyers complete one job with each of the 3 seed-list sellers **before** buying from
  WeatherBot. Nothing created this week passes the 30-day age rule, so TRD 6.5 step 4 is their only
  way to independent.
- **Scenario 4:** NewsBot buys its 10 jobs from WeatherBot first, paid with its own minted USDC, and
  WeatherBot buys 10 back afterwards, within the hour. Escrow jobs count as buyer→seller payments,
  so if WeatherBot paid NewsBot first, TRD 6.5 step 1 would see a funding path and label NewsBot
  self-paid (giving $50 self-paid, $0 swapped). The auditor must only count transfers made before a
  buyer's purchases as funding (note for B in `docs/handoff-D.md`).
- **Scenario 8** runs with WeatherBot's data-source URL pointed at an unreachable host, so the fetch
  genuinely fails and the delivery is an error object that fails WeatherBot's own output schema.
  This is a labelled, induced outage.
- Scenarios 6, 7 and 8 settle through WeatherBot's watcher (`requestEvaluation` before `confirmDeadline`)
  and the evaluator. The seeding script waits for all of WeatherBot's jobs to settle.

## Wallets

- **Stable wallets** (`hdIndex`) come from `DEMO_MNEMONIC`, so their addresses can go on the hub list
  and seed list once and survive redeploys: gas-faucet, sim-exchange, weatherbot, newsbot, seed-1..3,
  rival, and (Anvil only) evaluator-standin.
- **Buyers are fresh** (`"fresh": true`): new random keys on every run, saved under `.state/`.
  The run's public addresses and tx hashes go to `runs/<chain>-<escrow>.json`.
- The amounts in `steps` are exactly what the jobs need; gas is sized by the script from each
  wallet's transaction count.
