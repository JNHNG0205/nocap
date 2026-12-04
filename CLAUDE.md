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
2. Which ERC-8004 implementation, and whether it allows third-party feedback (else the TRD 8 fallback).
3. Tachi Signet toolchain: Foundry deploy, test ERC-20.
4. Exact Bloxchain SDK calls for roles, allowed targets and time-locked requests.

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

- Contracts: `cd contracts && forge build` / `forge test`. forge-std is a git submodule in `contracts/lib/`.
- TypeScript: `pnpm -r test` (no tests yet).
- Dashboard: `pnpm --filter @nocap/dashboard dev` / `build` / `lint`. Next.js 16 (App Router, `src/`, Tailwind 4).
  This Next.js may be newer than your training data. Read `apps/dashboard/AGENTS.md` and the bundled docs in `apps/dashboard/node_modules/next/dist/docs/` before writing dashboard code.
- Install: always run `pnpm install` from the repo root (one workspace, one lockfile).
