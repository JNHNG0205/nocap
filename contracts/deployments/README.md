# Deployments

Each deploy writes `<chainId>.json` here: `script/Deploy.s.sol` for Sepolia, `tachi/deploy.ts` for Tachi Signet. Demo runs write `<chainId>-demo.json`.

On Tachi the `EvaluatorRegistry` governance is `0x0`, so its evaluator list stays fixed at deployment (TRD 2.1). The `governance` field in `11155111.json` is the constructor argument (the interim deployer); the registry has since been handed over to the Bloxchain account (below).
Services and the dashboard read addresses from these files, never hard-coded.

## ERC-8004 registries

| Chain | IdentityRegistry | ReputationRegistry | Source |
|---|---|---|---|
| Sepolia (11155111) | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | `0x8004B663056A597Dffe9eCcC1965A193B7388713` | Official deployment, [erc-8004/erc-8004-contracts](https://github.com/erc-8004/erc-8004-contracts). Not ours, don't redeploy |
| Tachi Signet (1413695561) | `IdentityRegistryLite` `0x30d347252dF77ad131dE71Eb4cECc1970Be7F56f` | `ReputationRegistryLite` `0x5B84182Eb923029914C69039F9d6fD5B41313c44` | Ours (`src/tachi/`): the official ones exceed Tachi's 1M gas deploy cap. Same selectors and events. Deployed by `tachi/deploy.ts` into `1413695561.json` |

## Sepolia (chain id 11155111), deployed 2026-12-05

Deployer `0xC3944f694d2dcF9EBdB98B25C32BF6D1a86a2611`. **Governance: C's Bloxchain governed account `0x726aeff7dc7BB547723a1234922E5C25E3CA7F63`**, an EIP-1167 clone of the official Bloxchain `BasicAccount` implementation `0xcd82b509a099b69e612ebc8c20bbe9f900b17402` (listed in `@bloxchain/contracts` 2.0.0 `official-deployed-addresses.json`). It was handed over on 2026-12-06 in [`0x0fe14213…`](https://sepolia.etherscan.io/tx/0x0fe142130ceb5d190ff6be206ccc8c11ff8c51b312c6abebdc2749c562e38f7b); the deployer has no power left. Evaluators: `0x94cf43825e9821B5404c7c6016EcAFBD02efaeBc` and `0xa3bbD2cD55d28992813Ea61A09Ec3002A71b6A7A` (mnemonic keys 1 and 2, used by the demo; key 2's Tachi address is different), plus C's `0x13230DE4d43EE2a2E2bDf9f478A748D59168a4B0` ([add](https://sepolia.etherscan.io/tx/0x62d0fe9ddc05d5dec3a874657d38ce020d15ac21bf9e69fe422e098eb07d749a)) and `0xc78AeeD3696b0f5D74755d32fb1E5Ff61166F252` ([add](https://sepolia.etherscan.io/tx/0x59ae273dd1a3a0abe76b7029fdad1d0b8b27559c0f12ebe0ee83b9e1d95ce955)). The escrow assigns all four round-robin. Governed requests to `remove` the two test evaluators are pending (Bloxchain txIds 5 and 6, approvable after the 1-day time-lock; `services/governance/deployments/sepolia.json`). MockUSDC, EvaluatorRegistry and Escrow are source-verified on Sourcify (exact match). Start block 12275646.

| Contract | Address | Deploy tx |
|---|---|---|
| MockUSDC | [`0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC`](https://sepolia.etherscan.io/address/0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC) | [`0x75e4f008…`](https://sepolia.etherscan.io/tx/0x75e4f00858589cfa9a6ac7e11d42f31fab783cfdbbf68e004cae3889aefea435) |
| EvaluatorRegistry | [`0xB5B576E274951eC482254b32f3Fe7AF70614a222`](https://sepolia.etherscan.io/address/0xB5B576E274951eC482254b32f3Fe7AF70614a222) | [`0x3021f61c…`](https://sepolia.etherscan.io/tx/0x3021f61c9afcb8ea8903a0ab4f943666aad591e0ecb5f82b12fc6d346e635721) |
| Escrow | [`0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC`](https://sepolia.etherscan.io/address/0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC) | [`0x3f3abac1…`](https://sepolia.etherscan.io/tx/0x3f3abac1be6fe0c70249efb5188c73b7735e0b82adbc5a970cffa0c8d749ade1) |
| ERC-8004 Identity (official) | [`0x8004A818BFB912233c491871b3d84c89A494BD9e`](https://sepolia.etherscan.io/address/0x8004A818BFB912233c491871b3d84c89A494BD9e) | not ours |
| ERC-8004 Reputation (official) | [`0x8004B663056A597Dffe9eCcC1965A193B7388713`](https://sepolia.etherscan.io/address/0x8004B663056A597Dffe9eCcC1965A193B7388713) | not ours |

Role C's governed contracts, deployed with `governance_` = the Bloxchain account and source-verified on Sourcify (commit 544cf30). Deploy txs are not recorded in the repo; the address pages show them.

| Contract | Address |
|---|---|
| SellerStake | [`0xD3d9689C91AE2f54008631371Eed5809C9541316`](https://sepolia.etherscan.io/address/0xD3d9689C91AE2f54008631371Eed5809C9541316) |
| SeedList | [`0xe5543d96cad0Ec3a4525AaB1171cA4415C594465`](https://sepolia.etherscan.io/address/0xe5543d96cad0Ec3a4525AaB1171cA4415C594465) |
| Feedback (bound to the Escrow above) | [`0xC15e49cF4AEa933621376aE22950Be5FA90E9073`](https://sepolia.etherscan.io/address/0xC15e49cF4AEa933621376aE22950Be5FA90E9073) |
| Bloxchain governed account | [`0x726aeff7dc7BB547723a1234922E5C25E3CA7F63`](https://sepolia.etherscan.io/address/0x726aeff7dc7BB547723a1234922E5C25E3CA7F63) (txs and role wallets in `services/governance/deployments/sepolia.json`) |

## Sepolia end-to-end demo (PRD 10), run 2026-12-05T11:30Z

All actors are team-run test agents (addresses in `deployments/11155111-demo.json`). WeatherBot is agent #11739 on the official ERC-8004 Identity Registry, discovered by its on-chain `capabilities` metadata. The evaluator ran the deterministic checks only (integrity + format).

| # | Step | Actor | Tx |
|---|---|---|---|
| 1 | fund evaluator1 with 0.005 ETH for gas | deployer | [`0x5d346bd5…`](https://sepolia.etherscan.io/tx/0x5d346bd5e00f2333f4fed912e93f6ffb2bb56b5f12a5a102e7a783a69e05695a) |
| 2 | fund evaluator2 with 0.005 ETH for gas | deployer | [`0x30dbe534…`](https://sepolia.etherscan.io/tx/0x30dbe53433cefc0f070cebcb800733b9b0ac17a49fc6234eb0ee675dcf3a174a) |
| 3 | fund buyer with 0.005 ETH for gas | deployer | [`0x1b2232a6…`](https://sepolia.etherscan.io/tx/0x1b2232a6e483e93d654ae6051aec13a43a66f66faebc073f146e3466b80a59ce) |
| 4 | fund WeatherBot with 0.005 ETH for gas | deployer | [`0x627ec041…`](https://sepolia.etherscan.io/tx/0x627ec041698a0a88d72df3da069ec0dd231cd66158975e0c2935a8136aee2a60) |
| 5 | fund NewsBot with 0.005 ETH for gas | deployer | [`0xa7b63c7f…`](https://sepolia.etherscan.io/tx/0xa7b63c7f694ba2ded3b86ef8eaa678e4cc1443ea5347d214e12e4d7c38175feb) |
| 6 | mint 100 mUSDC to buyer | deployer | [`0x621c2bc1…`](https://sepolia.etherscan.io/tx/0x621c2bc1499dea5a7b444fa1a7cf381daa2611fa49dae3469760a123341db756) |
| 7 | register WeatherBot (capabilities: weather,forecast) | WeatherBot | [`0xe35c464c…`](https://sepolia.etherscan.io/tx/0xe35c464c856abe07000f1279e0fb76f351afe3d81273824f6eeb3cd6b5077ce1) |
| 8 | register NewsBot (capabilities: news,headlines) | NewsBot | [`0x952cad84…`](https://sepolia.etherscan.io/tx/0x952cad8472c54b24343b3c9f57e1b43a0718f6e6be65c32a4f86c8d7e312f051) |
| 9 | buyer approves escrow for 2 mUSDC | buyer | [`0x8e520a95…`](https://sepolia.etherscan.io/tx/0x8e520a95061894f36b61670ed973bea718d58def3050438365feed55588f4c17) |
| 10 | hire WeatherBot: "Forecast for Singapore on 2026-12-06" ($1) | buyer | [`0x14445c4c…`](https://sepolia.etherscan.io/tx/0x14445c4cd35aae7ac77ad85f83cb1b5e028981667c5dd1f6b56344e5798abc7f) |
| 11 | hire WeatherBot: "Forecast for London on 2026-12-06" ($1) | buyer | [`0x12651049…`](https://sepolia.etherscan.io/tx/0x12651049eb36b2c2158c1f8bafaff0a014b7a6807f9398b2955c01e3e003dc2d) |
| 12 | WeatherBot delivers job #1 (encrypted, bafkreigoms2…) | WeatherBot | [`0x36fa95e8…`](https://sepolia.etherscan.io/tx/0x36fa95e8b04e245b3d826870c1005308cacbe4d6649335eba329dac04ca8c25f) |
| 13 | WeatherBot delivers job #2 (encrypted, bafkreih5hjq…) | WeatherBot | [`0xaf390453…`](https://sepolia.etherscan.io/tx/0xaf390453e32fd00cd073deb6e0ffef30808a371ac4a662e87a8a243929f7778a) |
| 14 | WeatherBot requests evaluation of job #1 | WeatherBot | [`0x9a15b459…`](https://sepolia.etherscan.io/tx/0x9a15b459901eb876c84c9ba5f72bcf4a393a122aa606a46b7a9c40f95f6a554e) |
| 15 | WeatherBot requests evaluation of job #2 | WeatherBot | [`0x8678541c…`](https://sepolia.etherscan.io/tx/0x8678541c7f3a703b9fb8793311bd0d7c16711dd7be217762156912184e4978d7) |
| 16 | evaluator1 APPROVES job #1 (seller paid) | evaluator1 | [`0xd1b329a6…`](https://sepolia.etherscan.io/tx/0xd1b329a623c51a668411f26b220dea3468235c964307d154422b6037d9b13233) |
| 17 | evaluator2 REJECTS job #2 (buyer refunded) | evaluator2 | [`0x5063c6d7…`](https://sepolia.etherscan.io/tx/0x5063c6d700a3eff56db3d96f42e1f0095a6eb8fb52e92fe752b30ee9eb5cb514) |
| 18 | buyer records feedback: job #1 completed | buyer | [`0x877db00b…`](https://sepolia.etherscan.io/tx/0x877db00b4bd7bcd5e43b8ed67dec8168c7c3081760b0b8449ff841d30df15974) |
| 19 | buyer records feedback: job #2 rejected | buyer | [`0xa552ea32…`](https://sepolia.etherscan.io/tx/0xa552ea321ebb6fc61995b886cf3c34837bc6a146bc97beae430578f598d37502) |

Result read back from chain: job #1 **Completed** (seller paid), job #2 **Rejected** (buyer refunded), 2 feedback entries on the official Reputation Registry, escrow balance 0.


## Tachi Signet (EVM chain id 1413695561), redeployed 2026-12-06

Redeployed so the fixed evaluator list is role C's evaluator service keys (commit 790da33). Deployer `0x05Acf9aC62C841C07257714cF6df77f23Ea87187` (key 0 of `TACHI_MNEMONIC`). Governance `0x0`: evaluators fixed at deployment to `0x13230DE4d43EE2a2E2bDf9f478A748D59168a4B0` and `0xc78AeeD3696b0f5D74755d32fb1E5Ff61166F252` (C's main and backup service keys). Start height 2099541. Explorer: https://signet.tachibtcscan.com

`deploy.ts` prints deploy txs but doesn't record them, so only the addresses are listed; each address page shows its creation tx.

| Contract | Address |
|---|---|
| MockUSDC | [`0x847581D5D7a5360Df7b65E1d5F8dBC6bffBd56FA`](https://signet.tachibtcscan.com/address/0x847581D5D7a5360Df7b65E1d5F8dBC6bffBd56FA) |
| EvaluatorRegistry | [`0x7E5Bc6216F64c3A53dd3B94AB91E6396f7d9EfFB`](https://signet.tachibtcscan.com/address/0x7E5Bc6216F64c3A53dd3B94AB91E6396f7d9EfFB) |
| Escrow | [`0x63E5f9520F8ACE9230a137Bef1b741e232786576`](https://signet.tachibtcscan.com/address/0x63E5f9520F8ACE9230a137Bef1b741e232786576) |
| IdentityRegistryLite | [`0x30d347252dF77ad131dE71Eb4cECc1970Be7F56f`](https://signet.tachibtcscan.com/address/0x30d347252dF77ad131dE71Eb4cECc1970Be7F56f) |
| ReputationRegistryLite | [`0x5B84182Eb923029914C69039F9d6fD5B41313c44`](https://signet.tachibtcscan.com/address/0x5B84182Eb923029914C69039F9d6fD5B41313c44) |

## Tachi Signet end-to-end demo (PRD 9.2), run 2026-12-06T04:35Z

All actors are team-run test agents (`deployments/1413695561-demo.json` has their addresses). WeatherBot is agent #0 on the new IdentityRegistryLite, discovered by its on-chain `capabilities` metadata. The verdicts were sent by role C's evaluator service, not by the script (commit b25ac3b): job #1 completed by the main key, job #2 rejected on format by the backup key (PRD scenario 8). The demo file's `note` field still says "scripted deterministic checks only" and its `gasUsed` is 0 for the two verdict steps: both are artefacts of `demo.ts`, not of the run.

| # | Step | Actor | Tx |
|---|---|---|---|
| 1 | fund 5 actors' gas, mint 100 mUSDC to buyer | deployer | [`0cac70caae…`](https://signet.tachibtcscan.com/tx/0cac70caae33d3c51aa7f71836c492b29f42eef4b2d35c9b4105894c14f27e2b) |
| 2 | register WeatherBot (capabilities: weather,forecast) | WeatherBot | [`4e13a4dd33…`](https://signet.tachibtcscan.com/tx/4e13a4dd3374a622a061071879fcfee871852d6d8eab2ff8f3a7dfeb5e4354cc) |
| 3 | register NewsBot (capabilities: news,headlines) | NewsBot | [`2b64035649…`](https://signet.tachibtcscan.com/tx/2b64035649a3c510cbae888d4fcb6f597c682b7bb1a07cfdb3451a578c618b2a) |
| 4 | buyer approves escrow for 2 mUSDC | buyer | [`c1a5484f0f…`](https://signet.tachibtcscan.com/tx/c1a5484f0f0f16f07e40b72f2defab55389bd2174a5289316d74964f5f0cd6db) |
| 5 | hire WeatherBot: "Forecast for Singapore on 2026-12-06" ($1) | buyer | [`f2b5623018…`](https://signet.tachibtcscan.com/tx/f2b5623018bd9b10257c2fdec83a751d148804b667245240793856e88137bc53) |
| 6 | hire WeatherBot: "Forecast for London on 2026-12-06" ($1) | buyer | [`35ffc076d0…`](https://signet.tachibtcscan.com/tx/35ffc076d0ef1a0c1f3a9d37335ba0b5bd3434829b39dca3c73892dbe27c3313) |
| 7 | WeatherBot delivers job #1 (encrypted, bafkreidczc7…) | WeatherBot | [`66ef9bd7c6…`](https://signet.tachibtcscan.com/tx/66ef9bd7c684423f5bb3be555ea2890440d2866603fe8aadc3bfd43361cd8cc1) |
| 8 | WeatherBot delivers job #2 (encrypted, bafkreifuj7p…) | WeatherBot | [`8910750eb5…`](https://signet.tachibtcscan.com/tx/8910750eb569018071a22228c435cd9d1b8680d40d69e13b69aca6cb7a619593) |
| 9 | WeatherBot requests evaluation of job #1 | WeatherBot | [`b53712fa50…`](https://signet.tachibtcscan.com/tx/b53712fa507942fadf28dbeec0daf26be69832bb677a691a4fac054713322633) |
| 10 | WeatherBot requests evaluation of job #2 | WeatherBot | [`7d00a06e24…`](https://signet.tachibtcscan.com/tx/7d00a06e243d3d87a1d6a1069a75c2390c92175d28d5c6e374dbea8f61f40e8b) |
| 11 | evaluator service APPROVES job #1 (seller paid) | evaluator-service-1 | [`ac37223ec9…`](https://signet.tachibtcscan.com/tx/ac37223ec936827242cd17a62a8d1c0f64df4e1be33432f2d4e8b73d1e55f2b5) |
| 12 | evaluator service REJECTS job #2 (buyer refunded) | evaluator-service-2 | [`08d423296a…`](https://signet.tachibtcscan.com/tx/08d423296a5655bfb1305309a6feb6f2f91473a59ee6aa20d19085d2fd621732) |
| 13 | buyer records feedback: job #1 completed | buyer | [`35f6b1cd1d…`](https://signet.tachibtcscan.com/tx/35f6b1cd1d46dff86f25db269a5bc9b4de1059cb5727c2318878c352b518c6c7) |
| 14 | buyer records feedback: job #2 rejected | buyer | [`60cd82e998…`](https://signet.tachibtcscan.com/tx/60cd82e99874733a0beed15047b5fe0921e86ed9895f3a97104da6538f2b2dd6) |

Result read back from chain: job #1 **Completed** (seller paid), job #2 **Rejected** (buyer refunded), 2 feedback entries, buyer 99 / WeatherBot 1 / escrow 0 mUSDC.

## Previous Tachi deployment (superseded 2026-12-06)

Kept for its history: its demo and the evaluator takeover below are still on chain. Nothing reads these addresses any more (`config/hub-list.json` v4 points at the new Escrow).

Deployer `0x4B5923C3DF504015552BD3933709ab79212d575E` (key 0 of the mnemonic used then). Evaluator list fixed at deployment (governance `0x0`): keys 1 and 2 of the same mnemonic. Start height 2085275. Explorer: https://signet.tachibtcscan.com

| Contract | Address | Deploy tx |
|---|---|---|
| MockUSDC | [`0xCd58FCd3430FddAF8411d391136bC8c919F7e4fD`](https://signet.tachibtcscan.com/address/0xCd58FCd3430FddAF8411d391136bC8c919F7e4fD) | [`aaa8a3bb…`](https://signet.tachibtcscan.com/tx/aaa8a3bb1c2b30ff784a1e8cfd74da7371564008376f116e897f63e9ec886172) |
| EvaluatorRegistry | [`0x4c1B97C4b8e972Abc0F4ad80B9B789cD6C358a63`](https://signet.tachibtcscan.com/address/0x4c1B97C4b8e972Abc0F4ad80B9B789cD6C358a63) | [`f22832f5…`](https://signet.tachibtcscan.com/tx/f22832f56ac49879436e9f3f6c05f8908c529a16f2d42c40a21032b139f4cbf2) |
| Escrow | [`0xE744d01668D1C7FcC6fe01B68a3c5e99cFc4c619`](https://signet.tachibtcscan.com/address/0xE744d01668D1C7FcC6fe01B68a3c5e99cFc4c619) | [`33f6449a…`](https://signet.tachibtcscan.com/tx/33f6449ac8da8446a6b551503608459d00032986799f17b60da2e0d1f26469e5) |
| IdentityRegistryLite | [`0xc2959eB1B77932bED7238bb7ffD7a56Ae97d97af`](https://signet.tachibtcscan.com/address/0xc2959eB1B77932bED7238bb7ffD7a56Ae97d97af) | [`81b6448b…`](https://signet.tachibtcscan.com/tx/81b6448b5b2044e4d6d96861f889037e940052f8976d79e74ba90d7f4dcbe09a) |
| ReputationRegistryLite | [`0xBdf9461A32E947A7D06245274184d3E843620493`](https://signet.tachibtcscan.com/address/0xBdf9461A32E947A7D06245274184d3E843620493) | [`6943debd…`](https://signet.tachibtcscan.com/tx/6943debdb0221d223985a49fbc05a0fed3eb76c635440893cb0e80585793b28f) |

Evaluators: `0x94cf43825e9821B5404c7c6016EcAFBD02efaeBc`, `0x3044bA03aa5FD6D4D4b3ca25D04BaEaB9b9f339F`.

### Demo on the previous deployment, run 2026-12-05T07:26Z

All actors were team-run test agents (that run's demo file was overwritten by the 2026-12-06 run). Agent #0 (WeatherBot) was discovered by its on-chain `capabilities` metadata. The evaluator ran the deterministic checks only (integrity + format).

| # | Step | Actor | Tx |
|---|---|---|---|
| 0a | register WeatherBot, agent #0 (capabilities: weather,forecast), earlier run | WeatherBot | [`7fe3f0f592…`](https://signet.tachibtcscan.com/tx/7fe3f0f5926160ba8a75a9e305cca3bc1cae381ce6266a8db6b0083a2a5f3e47) |
| 0b | register NewsBot, agent #1 (capabilities: news,headlines), earlier run | NewsBot | [`e535bf209e…`](https://signet.tachibtcscan.com/tx/e535bf209e47e98421a88b19c8be9b480f2c8d5256a3f9634122062890cf285d) |
| 1 | fund 1 actors' gas, mint 100 mUSDC to buyer | deployer | [`0f6fdc76e7…`](https://signet.tachibtcscan.com/tx/0f6fdc76e7349b217b418bfc5053587bfc01c37c9807003eb78bee6a29f0cb56) |
| 2 | buyer approves escrow for 2 mUSDC | buyer | [`82e10d92f4…`](https://signet.tachibtcscan.com/tx/82e10d92f45ed35d0f25f1eb8b9a4aa407ff9b082613c905136e05e609108eb9) |
| 3 | hire WeatherBot: "Forecast for Singapore on 2026-12-06" ($1) | buyer | [`daf8af7904…`](https://signet.tachibtcscan.com/tx/daf8af7904197b3b3c613f9a3975c198b31075197917fb1640bb8d6331794a63) |
| 4 | hire WeatherBot: "Forecast for London on 2026-12-06" ($1) | buyer | [`0aaf4a874e…`](https://signet.tachibtcscan.com/tx/0aaf4a874e55f4c9e84378f2641b731b79760687a38a17b31952e66600d7e7b9) |
| 5 | WeatherBot delivers job #3 (encrypted, bafkreibyjsg…) | WeatherBot | [`d745dbe7cb…`](https://signet.tachibtcscan.com/tx/d745dbe7cbc7d05149451da644602ce003130b72ef5f06bfd834aa2655cc688c) |
| 6 | WeatherBot delivers job #4 (encrypted, bafkreigyvur…) | WeatherBot | [`56ae2ab9cb…`](https://signet.tachibtcscan.com/tx/56ae2ab9cbec142ae365160d665535509f3902ef368756d370c04479b11cf4b7) |
| 7 | WeatherBot requests evaluation of job #3 | WeatherBot | [`a531d048be…`](https://signet.tachibtcscan.com/tx/a531d048bedada5e17f6a296066004671b3d80cc140fe7f12d08b5579a75a8b4) |
| 8 | WeatherBot requests evaluation of job #4 | WeatherBot | [`8e7cd2fe07…`](https://signet.tachibtcscan.com/tx/8e7cd2fe07e1be0e247c7617fdd8a392fa75b9079f418faa90ec53bca0b5c447) |
| 9 | evaluator1 APPROVES job #3 (seller paid) | evaluator1 | [`cf0b553211…`](https://signet.tachibtcscan.com/tx/cf0b553211244910a510e0ce89bff34623ad6e3dd4c7ac75602b0cc1fc0035ef) |
| 10 | evaluator2 REJECTS job #4 (buyer refunded) | evaluator2 | [`85359d9c7c…`](https://signet.tachibtcscan.com/tx/85359d9c7cfdf1709a4fd443e604ff605d0aa7aad1f469b73cb7c4f8709ae096) |
| 11 | buyer records feedback: job #3 completed | buyer | [`979d580785…`](https://signet.tachibtcscan.com/tx/979d580785525e2bc39cad67b937fbc321a11a25afc4cc7015583f5f9329b6a2) |
| 12 | buyer records feedback: job #4 rejected | buyer | [`8ade6ca64a…`](https://signet.tachibtcscan.com/tx/8ade6ca64a6846776b30e948110c22199366e0810bc77342f3b6742e005e3a72) |

Result read back from chain: job #3 **Completed** (seller paid), job #4 **Rejected** (buyer refunded), 2 feedback entries.

**Evaluator takeover (TRD 3.3).** Job #2, from an earlier run, was assigned to evaluator2, which stayed silent. After its `evalDeadline`, evaluator1 took over and rejected the job, refunding the buyer: [`577f4dc3ae…`](https://signet.tachibtcscan.com/tx/577f4dc3ae7eb1a1e512e0af43590e223e5d4e868d8e37dbffe370bfd89cfbef). Before the deadline the same call reverted with `NotEvaluator()` in simulation. Escrow balance afterwards: 0.
