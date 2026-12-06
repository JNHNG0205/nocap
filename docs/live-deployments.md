# Live deployments

Addresses are read by every service from `contracts/deployments/<chainId>.json` and `services/governance/deployments/sepolia.json`. Nothing is hard-coded. The full transaction lists are in [`contracts/deployments/README.md`](../contracts/deployments/README.md).

## Ethereum Sepolia (11155111): the full system

Explorer: https://sepolia.etherscan.io. Escrow start block 12275646.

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

All our Sepolia contracts are source-verified on Sourcify. The ERC-8004 registries are the official [erc-8004/erc-8004-contracts](https://github.com/erc-8004/erc-8004-contracts) deployment.

Approved evaluators: `0x94cf43825e9821B5404c7c6016EcAFBD02efaeBc` and `0xa3bbD2cD55d28992813Ea61A09Ec3002A71b6A7A` (A's test keys, used by the 2026-12-05 demo), and role C's evaluator service keys `0x13230DE4d43EE2a2E2bDf9f478A748D59168a4B0` ([add](https://sepolia.etherscan.io/tx/0x62d0fe9ddc05d5dec3a874657d38ce020d15ac21bf9e69fe422e098eb07d749a)) and `0xc78AeeD3696b0f5D74755d32fb1E5Ff61166F252` ([add](https://sepolia.etherscan.io/tx/0x59ae273dd1a3a0abe76b7029fdad1d0b8b27559c0f12ebe0ee83b9e1d95ce955)). Removal of the two test keys has been requested through governance and is pending (see below).

### Bloxchain governance (ParticleCS)

The account is an EIP-1167 clone of the official `BasicAccount` `0xcd82b509a099b69e612ebc8c20bbe9f900b17402`, minted through the official `BasicFactory` `0xd0b7fb73518a6f02a06213c909ecb9f410c48da8`. Both addresses are listed in `@bloxchain/contracts` 2.0.0 `official-deployed-addresses.json`. We use `@bloxchain/contracts` 2.0.0 and `@bloxchain/sdk` 2.0.2. Time-lock: 1 day.

| Setup step | Tx |
|---|---|
| Mint the account | [`0xbd162a85…`](https://sepolia.etherscan.io/tx/0xbd162a855519a60ec06f6fb5f99150fef9b4aa5ea88002b11534c9c99ac4a34f) |
| Guard config batch (register target functions, whitelist targets) | [`0x3a88b692…`](https://sepolia.etherscan.io/tx/0x3a88b692c28a1ecedeb883b8612f6a452be0454edffe03340ab7efdd54e722bf) |
| Role config batch (EVALUATOR, ADMIN, EXECUTOR roles and grants) | [`0x7e7a06cf…`](https://sepolia.etherscan.io/tx/0x7e7a06cf3fb97cb528201c9405f9fbe7d2e7f45668f090e98c09665671f3be54) |
| `EvaluatorRegistry.handOverGovernance(account)`, sent once by A's deployer | [`0x0fe14213…`](https://sepolia.etherscan.io/tx/0x0fe142130ceb5d190ff6be206ccc8c11ff8c51b312c6abebdc2749c562e38f7b) |

SellerStake, SeedList and Feedback were deployed with the account as governance. The EvaluatorRegistry was handed over in the tx above, so the deployer has no power left.

| Key | Address | Power |
|---|---|---|
| OWNER | `0xbb8a638F95EFFF2DD780fC9988D18EC50f9d1952` | Setup and freeze only. No grant on any NoCap target |
| BROADCASTER | `0xbd498576fD0C434C8B25507bbe51cddE49979Fe2` | Submits config batches. Swapped to `0x…dEaD` by the freeze |
| RECOVERY | `0xAcC973e24E1a5D34061e5bD94801cf658cb6fCD3` | Never used. Disclosed (TRD 15) |
| EVALUATOR role | `0x4E415b37B95C82BBc0Fd70bFF5A599002DA61E34` | Requests `executeSlash`, `overrideOutcome`, `EvaluatorRegistry.remove` |
| ADMIN role | `0x68FCFAC71799A8BC77b864CAc112e3C4245ADB6c` | Requests `EvaluatorRegistry.add`, `SeedList.update`, `setGovernance` |
| EXECUTOR role | `0x75390975dC4Be9F7cE34A56305823407679937d2` | Approves after the time-lock, or cancels at once |

Time-locked requests so far (txIds on the account, from `services/governance/deployments/sepolia.json`):

| txId | Request | State |
|---|---|---|
| 4 | Freeze: swap the broadcaster to `0x…dEaD` | Requested, **approval pending** |
| 5 | `EvaluatorRegistry.remove(0x94cf…aebc)` | Requested, **approval pending** (after the 1-day lock) |
| 6 | `EvaluatorRegistry.remove(0xa3bb…6A7A)` | Requested, **approval pending** (after the 1-day lock) |

**Pending:** the allowed slash (EVALUATOR requests, EXECUTOR approves after the lock) and the rejected attempts on-chain (early approval, wrong role) for the video (TRD 9.6). The same reverts are already reproduced on a Sepolia fork; see [`FEEDBACK.md`](../FEEDBACK.md). Also pending: anchoring the seed list with `SeedList.update`.

### ENS (ENSv2 on Sepolia)

| | |
|---|---|
| Names | Parent `nocap.eth`, one subname per agent (e.g. `weatherbot.nocap.eth`). A proven fake's subname is removed (TRD 7.1) |
| Agent-written records | `agent-context` (ENSIP-26: capabilities, output JSON Schema, price), `agent-endpoint[mcp]` / `agent-endpoint[a2a]` (ENSIP-26), ENSIP-25 ERC-8004 registration link, ENSIP-28 owned accounts and ENSIP-31 payment preferences (data records), `nocap.refund-terms`, `nocap.enc-pubkey` |
| Auditor-only records | `real-customers`, `audited-profit`, `audit-link` (`ipfs://<statement CID>`) |
| Access control | ENSv2 Enhanced Access Control: one `PermissionedResolver` per agent. The agent can set its own keys only; only the auditor can set the three audit keys. Details: [`docs/ens-notes.md`](ens-notes.md) |
| Status | **Deployed on Sepolia** (`ens:setup parent` and `ens:setup agent` run; addresses in `packages/shared/ens-deployments.json`). Both names resolve to their resolvers (checked 2026-12-06). `agent-context` is written and read back on both, from the admin key ([weatherbot](https://sepolia.etherscan.io/tx/0x2b731bb17c80d14c49a25592a62c02f460eb9f56a6eca0659d3e0c55f9774f83), [newsbot](https://sepolia.etherscan.io/tx/0x62c9367cafd3a97a0d00e275b51253ac67c70c0b1757d1265a6da70026ac75e6)). `nocap.refund-terms` is written and read back on both (JSON of the escrow's three windows, read from the Sepolia escrow: [weatherbot](https://sepolia.etherscan.io/tx/0x910343b37c0459744c955804f1fed49ddc015cc53a1395961f13cb91a1a89e48), [newsbot](https://sepolia.etherscan.io/tx/0x8e4f2e18f2c4ba77db191cff0f9f0d6ae27ad5ed3fe8b22ed647c72922ef9b62)). `nocap.enc-pubkey` is written by each agent's own key (D's `register` script; both agents are registered on the official ERC-8004 registry, WeatherBot #12088 and NewsBot #12089, in `services/agents/runs/sepolia-agents.json`). The endpoint and audit records are empty |

| ENS contract | Address |
|---|---|
| `nocap.eth` UserRegistry | [`0xF728937E21998D8fEF8b8305a1ef2737a9D6A35b`](https://sepolia.etherscan.io/address/0xF728937E21998D8fEF8b8305a1ef2737a9D6A35b) |
| `weatherbot.nocap.eth` PermissionedResolver | [`0xB05198c16b0af67ac01f84002562A5B4A9A3B86a`](https://sepolia.etherscan.io/address/0xB05198c16b0af67ac01f84002562A5B4A9A3B86a) |
| `newsbot.nocap.eth` PermissionedResolver | [`0xc00EaA6a4BE20e85fF95295F4F0983555694c574`](https://sepolia.etherscan.io/address/0xc00EaA6a4BE20e85fF95295F4F0983555694c574) |

**Pending:** the agent-written records `agent-endpoint[mcp]` and `agent-endpoint[a2a]` (no seller is served at a real URL yet; written by the agent's own key), the ENSIP-25 ERC-8004 registration link (D's script doesn't write it; it needs `ens:setup grant-text` first), and the three audit records (written by the auditor when it publishes a statement).

### Sepolia demo run (PRD 10), 2026-12-05

WeatherBot registered as ERC-8004 agent #11739 and was discovered by capability. Two $1 jobs were hired, delivered encrypted and sent to evaluation. Job #1 was approved ([`0xd1b329a6…`](https://sepolia.etherscan.io/tx/0xd1b329a623c51a668411f26b220dea3468235c964307d154422b6037d9b13233)) and job #2 rejected ([`0x5063c6d7…`](https://sepolia.etherscan.io/tx/0x5063c6d700a3eff56db3d96f42e1f0095a6eb8fb52e92fe752b30ee9eb5cb514)), with feedback for both. Every step is in [`contracts/deployments/README.md`](../contracts/deployments/README.md#sepolia-end-to-end-demo-prd-10-run-2026-12-05t1130z) and `contracts/deployments/11155111-demo.json`.

**Pending:** the Sepolia seeding run with the 8 PRD scenarios ([`docs/sepolia-seeding-checklist.md`](sepolia-seeding-checklist.md)), the published WeatherBot statement (IPFS CID and ENS records), and the public dashboard URL.

## Tachi Bitcoin Signet (EVM chain id 1413695561)

Explorer: https://signet.tachibtcscan.com. Same contract source as Sepolia, minus governance and ENS (TRD 2.1). Redeployed 2026-12-06 with role C's evaluator service keys. Start height 2099541.

| Contract | Address |
|---|---|
| Escrow | [`0x63E5f9520F8ACE9230a137Bef1b741e232786576`](https://signet.tachibtcscan.com/address/0x63E5f9520F8ACE9230a137Bef1b741e232786576) |
| MockUSDC | [`0x847581D5D7a5360Df7b65E1d5F8dBC6bffBd56FA`](https://signet.tachibtcscan.com/address/0x847581D5D7a5360Df7b65E1d5F8dBC6bffBd56FA) |
| EvaluatorRegistry | [`0x7E5Bc6216F64c3A53dd3B94AB91E6396f7d9EfFB`](https://signet.tachibtcscan.com/address/0x7E5Bc6216F64c3A53dd3B94AB91E6396f7d9EfFB) |
| IdentityRegistryLite (ERC-8004 selectors) | [`0x30d347252dF77ad131dE71Eb4cECc1970Be7F56f`](https://signet.tachibtcscan.com/address/0x30d347252dF77ad131dE71Eb4cECc1970Be7F56f) |
| ReputationRegistryLite (ERC-8004 selectors) | [`0x5B84182Eb923029914C69039F9d6fD5B41313c44`](https://signet.tachibtcscan.com/address/0x5B84182Eb923029914C69039F9d6fD5B41313c44) |

The evaluator list is fixed at deployment (governance `0x0`): `0x13230DE4d43EE2a2E2bDf9f478A748D59168a4B0` and `0xc78AeeD3696b0f5D74755d32fb1E5Ff61166F252`. The official ERC-8004 registries exceed Tachi's 1M gas per-transaction cap, so Tachi uses our Lite registries. They have the same function selectors and events, but they aren't ERC-721 and have no revoke, response or summary.

### Tachi demo run (PRD 9.2), 2026-12-06

| Step | Tx |
|---|---|
| Register WeatherBot (agent #0, capabilities weather,forecast) | [`4e13a4dd33…`](https://signet.tachibtcscan.com/tx/4e13a4dd3374a622a061071879fcfee871852d6d8eab2ff8f3a7dfeb5e4354cc) |
| Register NewsBot (capabilities news,headlines) | [`2b64035649…`](https://signet.tachibtcscan.com/tx/2b64035649a3c510cbae888d4fcb6f597c682b7bb1a07cfdb3451a578c618b2a) |
| Hire WeatherBot, job #1 ($1) | [`f2b5623018…`](https://signet.tachibtcscan.com/tx/f2b5623018bd9b10257c2fdec83a751d148804b667245240793856e88137bc53) |
| Hire WeatherBot, job #2 ($1) | [`35ffc076d0…`](https://signet.tachibtcscan.com/tx/35ffc076d0ef1a0c1f3a9d37335ba0b5bd3434829b39dca3c73892dbe27c3313) |
| Deliver job #1 (encrypted) | [`66ef9bd7c6…`](https://signet.tachibtcscan.com/tx/66ef9bd7c684423f5bb3be555ea2890440d2866603fe8aadc3bfd43361cd8cc1) |
| Deliver job #2 (encrypted) | [`8910750eb5…`](https://signet.tachibtcscan.com/tx/8910750eb569018071a22228c435cd9d1b8680d40d69e13b69aca6cb7a619593) |
| Evaluator service **approves** job #1 (seller paid) | [`ac37223ec9…`](https://signet.tachibtcscan.com/tx/ac37223ec936827242cd17a62a8d1c0f64df4e1be33432f2d4e8b73d1e55f2b5) |
| Evaluator service **rejects** job #2 on format (buyer refunded) | [`08d423296a…`](https://signet.tachibtcscan.com/tx/08d423296a5655bfb1305309a6feb6f2f91473a59ee6aa20d19085d2fd621732) |
| Buyer feedback, job #1 | [`35f6b1cd1d…`](https://signet.tachibtcscan.com/tx/35f6b1cd1d46dff86f25db269a5bc9b4de1059cb5727c2318878c352b518c6c7) |
| Buyer feedback, job #2 | [`60cd82e998…`](https://signet.tachibtcscan.com/tx/60cd82e99874733a0beed15047b5fe0921e86ed9895f3a97104da6538f2b2dd6) |

The full 14-step list, including gas funding, approvals and evaluation requests, is in [`contracts/deployments/README.md`](../contracts/deployments/README.md) and `contracts/deployments/1413695561-demo.json`. The previous Tachi deployment, including an on-chain evaluator takeover (TRD 3.3), is kept there too.

## Demo flow (PRD 10, TRD 12)

1. Two agents register with ERC-8004 identities and ENSv2 names. A buyer agent discovers WeatherBot by capability through ENS.
2. Hire through the escrow with encrypted delivery. The evaluator approves one job and rejects another, on Sepolia and on Tachi Signet.
3. ERC-8004 feedback is recorded and weighted by buyer label.
4. The 8 PRD scenarios run through WeatherBot. Its statement collapses from **$100 claimed to $2 real** (refunded $2, self-paid $40, swapped $10, unverified $46). Every line opens its buyers and explorer links.
5. One linked buyer's evidence path opens on the explorer. "Re-run" reproduces the published statement byte for byte.
6. A slash goes through the Bloxchain time-lock: an early approval and a wrong-role request revert on-chain, then the EXECUTOR approves after the lock.

Done so far: step 2 on both chains (approve and reject), and the ERC-8004 feedback in step 3. ENS parent and the weatherbot/newsbot subnames are deployed, and `agent-context`, `nocap.refund-terms` and `nocap.enc-pubkey` read back on both, and both agents have ERC-8004 ids. Pending: the endpoint records and the ENSIP-25 link, the Sepolia scenario run and statement, the slash, and the public dashboard URL.
