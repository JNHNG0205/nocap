# Deployments

Each deploy writes `<chainId>.json` here: `script/Deploy.s.sol` for Sepolia, `tachi/deploy.ts` for Tachi Signet.
Services and the dashboard read addresses from these files, never hard-coded.

## ERC-8004 registries

| Chain | IdentityRegistry | ReputationRegistry | Source |
|---|---|---|---|
| Sepolia (11155111) | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | `0x8004B663056A597Dffe9eCcC1965A193B7388713` | Official deployment, [erc-8004/erc-8004-contracts](https://github.com/erc-8004/erc-8004-contracts). Not ours, don't redeploy |
| Tachi Signet (1413695561) | `IdentityRegistryLite` | `ReputationRegistryLite` | Ours (`src/tachi/`): the official ones exceed Tachi's 1M gas deploy cap. Same selectors and events. Deployed by `tachi/deploy.ts` into `1413695561.json` |

## Tachi Signet (EVM chain id 1413695561), deployed 2026-12-05

Deployer `0x4B5923C3DF504015552BD3933709ab79212d575E` (key 0 of `TACHI_MNEMONIC`). Evaluator list fixed at deployment (governance `0x0`): keys 1 and 2 of the same mnemonic. Start height 2085275. Explorer: https://signet.tachibtcscan.com

| Contract | Address | Deploy tx |
|---|---|---|
| MockUSDC | [`0xCd58FCd3430FddAF8411d391136bC8c919F7e4fD`](https://signet.tachibtcscan.com/address/0xCd58FCd3430FddAF8411d391136bC8c919F7e4fD) | [`aaa8a3bb…`](https://signet.tachibtcscan.com/tx/aaa8a3bb1c2b30ff784a1e8cfd74da7371564008376f116e897f63e9ec886172) |
| EvaluatorRegistry | [`0x4c1B97C4b8e972Abc0F4ad80B9B789cD6C358a63`](https://signet.tachibtcscan.com/address/0x4c1B97C4b8e972Abc0F4ad80B9B789cD6C358a63) | [`f22832f5…`](https://signet.tachibtcscan.com/tx/f22832f56ac49879436e9f3f6c05f8908c529a16f2d42c40a21032b139f4cbf2) |
| Escrow | [`0xE744d01668D1C7FcC6fe01B68a3c5e99cFc4c619`](https://signet.tachibtcscan.com/address/0xE744d01668D1C7FcC6fe01B68a3c5e99cFc4c619) | [`33f6449a…`](https://signet.tachibtcscan.com/tx/33f6449ac8da8446a6b551503608459d00032986799f17b60da2e0d1f26469e5) |
| IdentityRegistryLite | [`0xc2959eB1B77932bED7238bb7ffD7a56Ae97d97af`](https://signet.tachibtcscan.com/address/0xc2959eB1B77932bED7238bb7ffD7a56Ae97d97af) | [`81b6448b…`](https://signet.tachibtcscan.com/tx/81b6448b5b2044e4d6d96861f889037e940052f8976d79e74ba90d7f4dcbe09a) |
| ReputationRegistryLite | [`0xBdf9461A32E947A7D06245274184d3E843620493`](https://signet.tachibtcscan.com/address/0xBdf9461A32E947A7D06245274184d3E843620493) | [`6943debd…`](https://signet.tachibtcscan.com/tx/6943debdb0221d223985a49fbc05a0fed3eb76c635440893cb0e80585793b28f) |

Evaluators: `0x94cf43825e9821B5404c7c6016EcAFBD02efaeBc`, `0x3044bA03aa5FD6D4D4b3ca25D04BaEaB9b9f339F`.

## Tachi Signet end-to-end demo (PRD 9.2), run 2026-12-05T07:26Z

All actors are team-run test agents (`deployments/1413695561-demo.json` has their addresses). Agent #0 (WeatherBot) was discovered by its on-chain `capabilities` metadata. The evaluator ran the deterministic checks only (integrity + format).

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
