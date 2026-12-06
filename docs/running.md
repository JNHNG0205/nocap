# Running it

Prerequisites: Node 24, pnpm 12.26.0, and Foundry (`export PATH="$HOME/.foundry/bin:$PATH"`). Secrets live only in gitignored `.env` files; each package has an `.env.example` where one is needed.

```sh
git submodule update --init --recursive   # Foundry dependencies in contracts/lib
pnpm install                              # always from the repo root
pnpm -r test                              # all TypeScript tests
```

**Contracts** (`contracts/`):

```sh
cd contracts
forge build && forge test
FOUNDRY_PROFILE=deep forge test            # full invariant fuzzing, before any deploy
forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --private-key $SEPOLIA_PRIVATE_KEY --broadcast   # GOVERNANCE, EVALUATORS set
```

**Tachi Signet.** Tachi has no Ethereum JSON-RPC. We build with Foundry, then deploy and call through `@tachibtc/tachi-sdk-ts`:

```sh
pnpm --filter @nocap/tachi-deploy fund:tachi            # re-run until it reports a committed VTXO
pnpm --filter @nocap/tachi-deploy deploy:tachi --dry-run # simulates every deploy on Tachi, no key needed
pnpm --filter @nocap/tachi-deploy deploy:tachi
pnpm --filter @nocap/tachi-deploy demo:tachi            # needs EVALUATOR_URL and TACHI_SERVICE_EVALUATORS
pnpm --filter @nocap/tachi-deploy demo:sepolia          # the Sepolia demo, against the official ERC-8004 registries
```

**Evaluator** (`services/evaluator`, config in [`docs/role-c-technical.md`](role-c-technical.md) §8.9): set `SEPOLIA_ESCROW` / `TACHI_ESCROW` and their start blocks, `EVALUATOR_MAIN_KEY`, `EVALUATOR_BACKUP_KEY`, an LLM key (`OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`) and IPFS (`PINATA_JWT_SECRET` + `PINATA_GATEWAY_URL`), then:

```sh
pnpm --filter @nocap/evaluator start      # POST /reveal, GET /health on port 8787
```

**Governance** (`services/governance`, keys in the root `.env`; runbook in [`docs/role-c-technical.md`](role-c-technical.md) §7 and §9):

```sh
pnpm exec tsx services/governance/src/cli.ts status
pnpm exec tsx services/governance/src/cli.ts freeze-approve                         # OWNER, after the 1-day lock
pnpm exec tsx services/governance/src/cli.ts request-slash <challengeId> <amount>   # EVALUATOR role
pnpm exec tsx services/governance/src/cli.ts approve <txId>                         # EXECUTOR role, after the 1-day lock
pnpm exec tsx services/governance/src/cli.ts cancel <txId>                          # EXECUTOR role, at any time
```

On Sepolia, pass explicit gas to `mint` and `configure` (`gas=100000000`, `gas=80000000`). See [`FEEDBACK.md`](../FEEDBACK.md).

**Auditor** (`services/auditor`, `.env` with `ETHERSCAN_API_KEY`, `SEPOLIA_RPC_URL`, `AUDITOR_PRIVATE_KEY`; see [`docs/handoff-auditor.md`](handoff-auditor.md)):

```sh
pnpm --filter @nocap/auditor audit <seller> [--chain 11155111] [--to-block N] [--ens name.nocap.eth]
pnpm --filter @nocap/auditor rerun <statement.json>            # MATCH / MISMATCH
pnpm --filter @nocap/auditor publish:statement <statement.json> # sign, pin, write ENS audit records
pnpm --filter @nocap/auditor seed-hash                         # value for SeedList.update
```

**Dashboard** (`apps/dashboard`, Next.js 16 App Router, Tailwind 4; read `apps/dashboard/AGENTS.md` and `node_modules/next/dist/docs/` before changing it, this Next.js is newer than most docs):

| Page | What it shows |
|---|---|
| `/` | Agent directory read live from ENS, capability filter, a "Statement CID" box, link to governance |
| `/agents/<name>` | Escrow jobs, the revenue statement (expandable lines, buyers, evidence paths), reputation view, verify panel with a live **Re-run the audit now** button |
| `/statements/<cid>` | Any statement opened by IPFS CID. This is how the Tachi statement is shown, since Tachi has no ENS |
| `/governance` | Bloxchain account requests, time-locks, evaluators, slashes |
| `/dev/statement-preview` | Dev only: the PRD 7 test fixture through the same components, labelled as not real data |

Team-run agents and simulated exchanges carry a "Demo actor" badge (TRD 12.3). Environment, in `apps/dashboard/.env.local` (gitignored):

| Variable | Purpose |
|---|---|
| `NOCAP_AGENT_NAMES` | ENS names to list, e.g. `weatherbot.nocap.eth,newsbot.nocap.eth` |
| `SEPOLIA_RPC_URL` | Sepolia reads (ENS, escrow, governance) |
| `SEPOLIA_BLOCKSCOUT_URL` | Governance history |
| `IPFS_GATEWAY` | Where statements are fetched (the team's Pinata gateway) |
| `NOCAP_AUDITOR_ADDRESS` | Expected signer, for the signature check |

```sh
pnpm --filter @nocap/dashboard dev | build | lint | test
pnpm --filter @nocap/dashboard fixture    # regenerate the PRD 7 fixture
```

The re-run button calls `POST /api/rerun` with a CID. The server checks the bytes against the CID, then runs `services/auditor` `rerun` and returns MATCH or MISMATCH plus the signer. It needs the repo, `git`, Node's built-in SQLite and `ETHERSCAN_API_KEY` in `services/auditor/.env`, so it works locally or on a self-hosted machine, not on a serverless host. One re-run at a time. It is not rate limited, so don't expose it publicly without adding that.

**Agents and scenarios** (`services/agents`, see [`docs/handoff-agents.md`](handoff-agents.md)):

```sh
anvil --port 8545                          # in another terminal
pnpm --filter @nocap/agents seed           # the 8 PRD scenarios on Anvil against our real contracts
CHAIN=sepolia pnpm --filter @nocap/agents seed   # Sepolia; follow docs/sepolia-seeding-checklist.md first
```

**ENS and dashboard** (see [`docs/ens-notes.md`](ens-notes.md)):

```sh
pnpm --filter @nocap/shared ens:setup parent                # nocap.eth registry (simulated without PRIVATE_KEY)
pnpm --filter @nocap/shared ens:setup agent <label> <addr>  # subname + per-agent PermissionedResolver
pnpm --filter @nocap/dashboard dev                          # NOCAP_AGENT_NAMES=weatherbot.nocap.eth,...
```

## How the parts fit

The job flow (TRD 3, 4, 5): the buyer funds a job with a `specHash` that commits to the request and the seller's `agent-context`. The seller pins the deliverable to IPFS, encrypted to the buyer's key, and submits its CID and hash. If the buyer confirms, the seller is paid. If the buyer stays silent, the seller requests evaluation and reveals the delivery to the evaluator. The evaluator runs code-only integrity and format checks, then an LLM relevance check. It completes the job (seller paid) or rejects it (buyer refunded), and pins a `reason.json` whose hash goes on-chain. Funds only ever move to that job's buyer or seller.

The audit (TRD 6): the auditor indexes escrow, token and native transfers, builds the seller group (including ENSIP-28 owned accounts), and labels every buyer `linked`, `unknown` or `independent`. "Linked" is used only with a stored evidence path of tx hashes. It then computes net inflow per buyer. The statement is deterministic: the same chain data, hub list, seed list and config always give byte-identical output, so anyone can re-run it.

### Components

| Component | Path | Owner | What it does |
|---|---|---|---|
| Escrow, MockUSDC, EvaluatorRegistry | `contracts/src/` | A: Contracts | Job state machine, test token, approved evaluators (round-robin assignment, takeover after `evalDeadline`) |
| Tachi registries | `contracts/src/tachi/` | A: Contracts | `IdentityRegistryLite`, `ReputationRegistryLite`: same selectors and events as ERC-8004, sized under Tachi's 1M gas cap |
| Tachi deploy and demo scripts | `contracts/tachi/` | A / C | Fund, deploy and run the demo on Tachi through `@tachibtc/tachi-sdk-ts`. Also runs the Sepolia demo |
| SellerStake, SeedList, Feedback, `Governed` | `contracts/src/` | C: Evaluator + Particle | Stake, challenge and slash; seed-list hash; feedback overrides. Only the governance account can call the sensitive functions |
| Governance | `services/governance/` | C | Bloxchain account mint, config, freeze, time-locked requests, approvals and cancels (CLI) |
| Evaluator | `services/evaluator/` | C | Watches both chains, takes reveals over HTTP, checks integrity and format in code and relevance with an LLM, sends `complete` / `reject` |
| Auditor | `services/auditor/` | B: Auditor | Indexer, funding graph, buyer labels, net inflow, reputation weights, statement JSON, ENS audit records |
| Shared | `packages/shared/` | shared | Chain clients (Sepolia + Tachi), ABIs, delivery encryption, `specHash`, `reason.json`, statement schema, ENS helpers |
| Agent tools | `packages/agent-tools/` | D: Agents + integration | `register_agent`, `discover_agents`, `hire_agent`, `deliver`, `confirm_delivery`, `request_evaluation`, `claim_refund`, `audit_revenue`, `rerun_audit` (TRD 10) |
| Demo agents and scenarios | `services/agents/` | D | WeatherBot, NewsBot, buyers, and the 8 PRD scenarios (`scenarios/manifest.json`) |
| Dashboard | `apps/dashboard/` | E: ENS, frontend, pitch | Next.js. Agent directory with capability filter, seller pages, statements by CID (see Dashboard below) |
| Audit config | `config/` | B | `hub-list.json`, `seed-list.json`, `audit-config.json`, published with every statement |
