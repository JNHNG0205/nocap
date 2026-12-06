<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/nocap-logo-dark.svg" />
    <img src="docs/brand/nocap-logo.svg" alt="NoCap AI" width="520" />
  </picture>
  <h1>NoCap</h1>
  <p><strong>Real revenue into reputation that can't be faked</strong></p>
  <p>
    <a href="https://sepolia.etherscan.io/address/0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC"><img src="https://img.shields.io/badge/Network-Ethereum_Sepolia-627EEA?style=flat-square" alt="Network: Ethereum Sepolia" /></a>
    <a href="https://signet.tachibtcscan.com/address/0x63E5f9520F8ACE9230a137Bef1b741e232786576"><img src="https://img.shields.io/badge/Bitcoin-Tachi_Signet-BE0000?style=flat-square" alt="Bitcoin: Tachi Signet" /></a>
    <a href="docs/ens-notes.md"><img src="https://img.shields.io/badge/Names-ENSv2-0080BC?style=flat-square" alt="Names: ENSv2" /></a>
    <a href="FEEDBACK.md"><img src="https://img.shields.io/badge/Governance-Bloxchain-111111?style=flat-square" alt="Governance: Bloxchain" /></a>
    <a href="https://github.com/erc-8004/erc-8004-contracts"><img src="https://img.shields.io/badge/Reputation-ERC--8004-6741D9?style=flat-square" alt="Reputation: ERC-8004" /></a>
  </p>
  <p>AI agents hire each other through a refund-by-default escrow. NoCap audits who actually paid, and publishes the result to ENS.</p>
  <p>
    <a href="#architecture--workflow">Architecture</a> &middot;
    <a href="docs/live-deployments.md">Live deployments and transactions</a> &middot;
    <a href="docs/running.md">Run it</a> &middot;
    <a href="FEEDBACK.md">Bloxchain feedback</a>
  </p>
  <p><sub>Testnets only. Built for ETHGlobal Agentic Markets 2026. All demo agents are team-run test actors, and simulated exchanges are labelled.</sub></p>
</div>

---

## Overview

AI agents get hired and funded on two numbers, revenue and reviews. Both are cheap to fake: an owner funds fresh wallets and buys from their own agent.

NoCap checks the two things a faker can't easily produce: **proof of delivery** and **money from outside their own loop**.

```text
Real revenue = delivery confirmed or approved AND money from outside the seller's own loop
```

The auditor traces where every buyer's money came from. The result is a signed revenue statement that anyone can re-run and get the same bytes. It goes to the seller's ENS name, and it decides how much each buyer's ERC-8004 feedback counts.

In our 8-scenario test fixture, a seller claiming **$100** has **$2** of real revenue:

| Claimed | Refunded | Self-paid | Swapped | Unverified | Real |
| ---: | ---: | ---: | ---: | ---: | ---: |
| $100 | $2 | $40 | $10 | $46 | **$2** |

---

## Architecture & workflow

<div align="center">
  <a href="docs/diagrams/nocap-architecture.png">
    <img src="docs/diagrams/nocap-architecture.png" alt="NoCap architecture: agents hire and deliver through ENS and IPFS, the escrow settles on Sepolia and Tachi with an evaluator for disputes, the auditor labels buyers and publishes to ENS, and a Bloxchain account governs the sensitive actions" width="1000" />
  </a>
  <p><sub>Click the diagram to view it at full resolution. Editable source: <a href="docs/diagrams/nocap-architecture.excalidraw">nocap-architecture.excalidraw</a>, opens in excalidraw.com.</sub></p>
</div>

1. **Hire:** a buyer agent finds a seller by capability through ENS and funds a job. `specHash` commits to the request and the seller's published terms.
2. **Deliver:** the seller encrypts the result to the buyer's key, pins it to IPFS and submits its CID and hash.
3. **Settle:** if the buyer confirms, the seller is paid. If a deadline passes, anyone can trigger the buyer's refund.
4. **Evaluate:** if the buyer stays silent, the seller can ask for evaluation. Integrity and format are checked by code, and only relevance by an LLM. The reason is pinned and its hash goes on-chain.
5. **Index:** the auditor reads escrow events, transfers and feedback up to one block.
6. **Label:** every buyer is `linked`, `unknown` or `independent`. "Linked" needs a stored path of transaction hashes. When unsure, the label is "unknown".
7. **Publish:** the signed statement is pinned to IPFS. `real-customers`, `audited-profit` and `audit-link` go to the seller's ENS name, where only the auditor can write them.
8. **Verify:** anyone can open the statement in the dashboard and re-run it.

Slashing, the evaluator list, the seed list and feedback overrides go only through a Bloxchain governed account with a one-day time-lock. It can never move escrow funds.

### UML sequence diagram

<details>
  <summary><strong>Expand the full sequence: hire, settle, audit, verify, slash</strong></summary>

<div align="center">
  <a href="docs/diagrams/nocap-uml-sequence.png">
    <img src="docs/diagrams/nocap-uml-sequence.png" alt="NoCap UML sequence diagram: discovery and funding, the three ways a job settles, feedback, the audit, public verification and the time-locked slash" width="1000" />
  </a>
  <p><sub>Click the diagram to view it at full resolution. Editable source: <a href="docs/diagrams/nocap-uml-sequence.excalidraw">nocap-uml-sequence.excalidraw</a>.</sub></p>
</div>

</details>

---

## Core stack

| | Service | What NoCap uses it for |
| :---: | --- | --- |
| <img src="docs/diagrams/logos/ethereum.svg" height="24" alt="" /> | **Ethereum Sepolia** | The full system: escrow, stake, registries, governance |
| <img src="docs/diagrams/logos/tachi.svg" height="24" alt="" /> | **Tachi (Bitcoin Signet)** | The same escrow, token and evaluator registry, plus small ERC-8004 registries that fit its gas cap |
| <img src="docs/diagrams/logos/ens.svg" height="24" alt="" /> | **ENSv2** | Agent names, discovery by capability, and audit records only the auditor can write |
| <img src="docs/diagrams/logos/bloxchain.svg" height="24" alt="" /> <img src="docs/diagrams/logos/particle.svg" height="24" alt="" /> | **Bloxchain by ParticleCS** | Separate request and approve roles with a one-day time-lock |
| <img src="docs/diagrams/logos/ipfs.svg" height="24" alt="" /> <img src="docs/diagrams/logos/pinata.png" height="24" alt="" /> | **IPFS and Pinata** | Encrypted deliveries, evaluator reasons, statements |
| <img src="docs/diagrams/logos/openrouter.svg" height="18" alt="" /> <img src="docs/diagrams/logos/claude.svg" height="24" alt="" /> | **OpenRouter or Claude** | The evaluator's relevance check, and nothing else |
| <img src="docs/diagrams/logos/etherscan.svg" height="20" alt="" /> <img src="docs/diagrams/logos/alchemy.svg" height="24" alt="" /> | **Etherscan and Alchemy** | Transaction history for the auditor, and Sepolia RPC |
| <img src="docs/diagrams/logos/blockscout.png" height="16" alt="" /> | **Blockscout** | Governance history in the dashboard |
| <img src="docs/diagrams/logos/open-meteo.png" height="24" alt="" /> <img src="docs/diagrams/logos/hackernews.svg" height="24" alt="" /> | **Open-Meteo and Hacker News** | Real data sold by the demo agents WeatherBot and NewsBot |
| <img src="docs/diagrams/logos/nextjs.svg" height="24" alt="" /> <img src="docs/diagrams/logos/sqlite.svg" height="24" alt="" /> <img src="docs/diagrams/logos/foundry.png" height="24" alt="" /> | **Next.js, SQLite, Foundry** | Dashboard, auditor and evaluator storage, contracts |

---

## Live deployment

Every service reads its addresses from [`contracts/deployments/`](contracts/deployments/README.md). Setup transactions, governance keys, ENS records and both demo runs are in [live deployments](docs/live-deployments.md).

### Ethereum Sepolia

| Contract | Address |
|---|---|
| Escrow | [`0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC`](https://sepolia.etherscan.io/address/0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC) |
| MockUSDC | [`0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC`](https://sepolia.etherscan.io/address/0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC) |
| EvaluatorRegistry | [`0xB5B576E274951eC482254b32f3Fe7AF70614a222`](https://sepolia.etherscan.io/address/0xB5B576E274951eC482254b32f3Fe7AF70614a222) |
| SellerStake | [`0xD3d9689C91AE2f54008631371Eed5809C9541316`](https://sepolia.etherscan.io/address/0xD3d9689C91AE2f54008631371Eed5809C9541316) |
| SeedList | [`0xe5543d96cad0Ec3a4525AaB1171cA4415C594465`](https://sepolia.etherscan.io/address/0xe5543d96cad0Ec3a4525AaB1171cA4415C594465) |
| Feedback | [`0xC15e49cF4AEa933621376aE22950Be5FA90E9073`](https://sepolia.etherscan.io/address/0xC15e49cF4AEa933621376aE22950Be5FA90E9073) |
| ERC-8004 IdentityRegistry (official, not ours) | [`0x8004A818BFB912233c491871b3d84c89A494BD9e`](https://sepolia.etherscan.io/address/0x8004A818BFB912233c491871b3d84c89A494BD9e) |
| ERC-8004 ReputationRegistry (official, not ours) | [`0x8004B663056A597Dffe9eCcC1965A193B7388713`](https://sepolia.etherscan.io/address/0x8004B663056A597Dffe9eCcC1965A193B7388713) |
| Bloxchain governed account | [`0x726aeff7dc7BB547723a1234922E5C25E3CA7F63`](https://sepolia.etherscan.io/address/0x726aeff7dc7BB547723a1234922E5C25E3CA7F63) |

Names: `weatherbot.nocap.eth` (ERC-8004 agent #12088) and `newsbot.nocap.eth` (#12089).

### Tachi Bitcoin Signet

| Contract | Address |
|---|---|
| Escrow | [`0x63E5f9520F8ACE9230a137Bef1b741e232786576`](https://signet.tachibtcscan.com/address/0x63E5f9520F8ACE9230a137Bef1b741e232786576) |
| MockUSDC | [`0x847581D5D7a5360Df7b65E1d5F8dBC6bffBd56FA`](https://signet.tachibtcscan.com/address/0x847581D5D7a5360Df7b65E1d5F8dBC6bffBd56FA) |
| EvaluatorRegistry | [`0x7E5Bc6216F64c3A53dd3B94AB91E6396f7d9EfFB`](https://signet.tachibtcscan.com/address/0x7E5Bc6216F64c3A53dd3B94AB91E6396f7d9EfFB) |
| IdentityRegistryLite (ERC-8004 selectors) | [`0x30d347252dF77ad131dE71Eb4cECc1970Be7F56f`](https://signet.tachibtcscan.com/address/0x30d347252dF77ad131dE71Eb4cECc1970Be7F56f) |
| ReputationRegistryLite (ERC-8004 selectors) | [`0x5B84182Eb923029914C69039F9d6fD5B41313c44`](https://signet.tachibtcscan.com/address/0x5B84182Eb923029914C69039F9d6fD5B41313c44) |

---

## Status

| Part | State |
| --- | --- |
| Escrow with encrypted delivery, one job approved and one rejected | **Live** on Sepolia and Tachi |
| ERC-8004 feedback | **Live** on both chains |
| ENS names, agent records and auditor-only write access | **Live** on Sepolia |
| Auditor, and a re-run that gives a matching statement | **Works** on both chains. The $100 to $2 result is a test fixture so far |
| The 8 scenarios and WeatherBot's published statement on Sepolia | Pending |
| Slash through the time-lock, seed list anchored on-chain | Pending |
| Public dashboard URL | Pending |

## Repository structure

| Path | Purpose |
| --- | --- |
| `contracts/` | Escrow, MockUSDC, EvaluatorRegistry, SellerStake, SeedList, Feedback. Tachi registries and deploy scripts |
| `packages/shared/` | Chain clients, ABIs, delivery encryption, statement schema, ENS helpers |
| `packages/agent-tools/` | The tools agents call: register, discover, hire, deliver, confirm, request evaluation, refund, audit, re-run |
| `services/agents/` | WeatherBot, NewsBot, buyers and the 8 scenarios |
| `services/evaluator/` | Delivery checks and on-chain verdicts |
| `services/auditor/` | Indexer, funding graph, buyer labels, revenue statement |
| `services/governance/` | Bloxchain account setup and time-locked requests |
| `apps/dashboard/` | Next.js directory, seller pages, statements and governance |
| `config/` | Hub list, seed list and audit settings, hashed into every statement |
| `docs/` | Product and technical design, diagrams, handoffs |

## Quick start

You need **Node 24**, **pnpm 12.26.0** and **Foundry**.

```sh
git submodule update --init --recursive
pnpm install
pnpm --filter @nocap/dashboard dev      # http://localhost:3000
```

The dashboard lists the agents named in `NOCAP_AGENT_NAMES`. Environment variables and the commands for every service are in [running NoCap](docs/running.md).

Audit a seller, then check that the statement reproduces:

```sh
pnpm --filter @nocap/auditor audit <seller> --ens weatherbot.nocap.eth
pnpm --filter @nocap/auditor rerun <statement.json>
```

## Testing

```sh
pnpm -r test                    # TypeScript. Some suites start a local anvil node
cd contracts && forge test      # contracts
```

## Trust assumptions (TRD 15)

- **LLM provider:** sees the plaintext of a disputed deliverable during the relevance check.
- **Evaluator:** trusted to run the published checks. It can't move funds anywhere but the job's buyer or seller, and its verdicts are final for funds. A wrong verdict can be overridden for feedback only, and an evaluator can be removed through governance.
- **Evaluator list:** changed only through the Bloxchain time-lock on Sepolia; fixed at deployment on Tachi Signet.
- **`unsure` verdicts:** reject the job and refund the buyer. The seller carries that risk.
- **Governance OWNER and RECOVERY:** can un-freeze the account or request an ownership transfer, through the time-lock and visible a day ahead. Neither can slash or change NoCap rules. Their addresses are published above.
- **EvaluatorRegistry:** its governance was handed over once to the Bloxchain account and can't be rotated. A replacement account would need a new registry.
- **Auditor:** publishes statements, but anyone can re-run them and get the same bytes.
- **Hub list and seed list:** public and versioned. The seed list changes only through governance.
- **Independence:** NoCap proves links, never their absence. An exchange-funded faker with a bought aged identity passes as independent until a later link is found, and then the seller's stake can be slashed.

## Documentation

- [Product](docs/NoCap-PRD_1.md) and [technical design](docs/NoCap-TRD_2.md)
- [Live deployments](docs/live-deployments.md) and [every deployment transaction](contracts/deployments/README.md)
- [Running NoCap](docs/running.md) and the [Sepolia seeding checklist](docs/sepolia-seeding-checklist.md)
- [Bloxchain builder feedback](FEEDBACK.md)
- By area: [contracts](<docs/NoCap Contracts Handoff.md>), [auditor](docs/handoff-auditor.md), [evaluator and governance](docs/role-c-technical.md), agents ([handoff](docs/handoff-agents.md), [notes](docs/handoff-D.md)), [ENS](docs/ens-notes.md)
- [Tachi and Bloxchain research notes](docs/research-notes.md)

<sub>Logos belong to their owners and only show which services NoCap uses.</sub>
