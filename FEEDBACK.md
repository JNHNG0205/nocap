# Bloxchain Builder Feedback

Required by the ParticleCS (Bloxchain) prize (TRD 13). Fill in as we integrate `@bloxchain/contracts` and `@bloxchain/sdk`.

## SDK (`@bloxchain/sdk` 2.0.2, `@bloxchain/contracts` 2.0.0), from Task 11 (governance setup, Sepolia fork)

Checked against the installed `dist/*.d.ts` and the shipped Solidity. The README links to `../../docs/*` (API reference, RuntimeRBAC guide), but the npm package doesn't ship those files, so the `.d.ts` JSDoc was our only reference.

- **All 11 calls named in our plan exist with the documented shape.** They are `BasicFactory.cloneBlox`, `GuardController.guardConfigBatchRequestAndApprove`, `RuntimeRBAC.roleConfigBatchRequestAndApprove`, `resolveHandlerForSelectors`, `executeWithTimeLock`, `approveTimeLockExecution`, `cancelTimeLockExecution`, `SecureOwnable.updateBroadcasterRequest`/`updateBroadcasterDelayedApproval`, `waitForTransactionAndAssertInner` and `flowReadiness`.
- **No end-to-end example of a config batch.** You must put these together yourself:
  - `createMetaTxParams(account, GUARD_CONFIG_BATCH_META_SELECTOR, SIGN_META_REQUEST_AND_APPROVE, metaTxDeadlineFor(...), 0n, owner)`
  - `MetaTransactionBuilder.createTxParams(owner, account, 0n, 0n, CONTROLLER_CONFIG_BATCH, GUARD_CONFIG_BATCH_EXECUTE_SELECTOR, guardConfigBatchExecutionParams(...))`
  - `MetaTransactionSigner.createUnsignedMetaTransactionForNew`, then `signMetaTransactionWithWallet`
  - the broadcaster submits.

  The role batch follows the same steps with the `RUNTIME_RBAC_*` constants. A `buildConfigBatchMetaTx(kind, actions, ownerWallet)` helper would remove most of the setup code.
- **`*ExecutionParams` / `encode*` take an unused `(client, definitionAddress)`.** The parameters are underscored, and encoding is done locally. We pass `getOfficialAddress(network, '…Definitions')` anyway. Either drop the parameters or document that they are ignored.
- **Mint revert is masked.** `cloneBlox(..., timeLockPeriodSec: 3600)` reverts `OperationFailed()` (0x0364eed2) from `BasicFactory._register`, because it ignores the result of the low-level `initialize` call. The real cause, `InvalidTimeLockPeriod(3600)` (0xf027e09d), only shows up in a `debug_traceCall`. Bubbling the inner revert data up would make this much easier to diagnose.
- **Gas:** the Sepolia catalog row sets `sendWithGasLimit` to 100M. Forking Sepolia with anvil needed `--gas-limit 300000000`.
- **`resolveHandlerForSelectors` works as documented:**
  - It returns `[selector]` for runtime-registered target selectors.
  - It returns the schema value for the built-in `executeWithTimeLock` / `approveTimeLockExecution` / `cancelTimeLockExecution` handlers.
  - It only works after the guard batch that registers the function has landed, so the role batch must be built later.
- **Role-gated views** (`getActiveRolePermissions`, `getFunctionSchema`, `getPendingTransactions`) need `setReadSender` or a `readAs` parameter. Without one they revert `NoPermission(0x0)`. `flowReadiness` documents this clearly.
- **`readiness` gaps.** `flowReadiness` checks a selector's schema, whitelist and grants. It doesn't flag a role that holds *extra* grants or meta bits (3–8). We added that check ourselves with `getActiveRolePermissions`. This matters because grants on the built-in handler selectors have `isGrantRevocable: false`.
- **Gas for `approveTimeLockExecution`.** The record's `gasLimit` is forwarded with `call{gas: ...}`, and an inner failure doesn't revert the outer transaction. So `eth_estimateGas` can pick a value that makes the inner call run out of gas while the outer transaction succeeds. We send an explicit `gas` and always check with `waitForTransactionAndAssertInner`.

### Reverts observed on a Sepolia fork (real BasicFactory `0xd0B7…8Da8` clone)

| Attempt | Revert (selector) | Where |
|---|---|---|
| Mint with `timeLockPeriodSec = 3600` | `OperationFailed()` 0x0364eed2; the inner revert is `InvalidTimeLockPeriod(3600)` 0xf027e09d | factory / clone initialize |
| EXECUTOR approves before release | `BeforeReleaseTime(releaseTime, now)` 0xee142cd7 | approve |
| EVALUATOR approves | `NoPermission(evaluator)` 0xf37a3442 | approve |
| ADMIN requests `executeSlash` | `NoPermission(admin)` 0xf37a3442 | request |
| EVALUATOR requests `executeSlash` on a non-whitelisted SellerStake | `TargetNotWhitelisted(target, 0x6b93877e)` 0x1fe7e0ac | **request** (`EngineBlox._txRequest` checks the whitelist first, and checks it again at approve) |
| Approve a cancelled request | `TransactionStatusMismatch(1, 4)` 0x10423d7c | approve |
| Owner approves the broadcaster freeze before release | `BeforeReleaseTime` 0xee142cd7 | approve |
| Role batch from the old broadcaster after freezing to `0x…dEaD` | `NoPermission(oldBroadcaster)` 0xf37a3442 | `_validateBroadcaster` |

## Live Sepolia setup (2026-12-05/06)

Account [`0x726aeff7dc7BB547723a1234922E5C25E3CA7F63`](https://sepolia.etherscan.io/address/0x726aeff7dc7BB547723a1234922E5C25E3CA7F63) is a clone of the official `BasicAccount` `0xcd82b509a099b69e612ebc8c20bbe9f900b17402`, minted through the official `BasicFactory` `0xd0b7fb73518a6f02a06213c909ecb9f410c48da8`. Both addresses come from `@bloxchain/contracts` 2.0.0 `official-deployed-addresses.json`. Transactions are in `services/governance/deployments/sepolia.json`.

- **The mint costs far more gas on Sepolia than locally.** Since about 2026-12-05 Sepolia runs a raised-gas fork. A `cloneBlox` mint used about 76.7M gas on chain, against 16.2M under Foundry 1.7.1. Public nodes cap `eth_call` below that, so the SDK's pre-flight simulation reverted with `OperationFailed()` and looked like a real failure. We now pass an explicit limit (`mint gas=100000000`) and skip the node pre-flight (`simulationMode: 'skip'`). `waitForTransactionAndAssertInner` still checks the result. The catalog's `sendWithGasLimit` of 100M was the right number. A note that it must be sent as-is, not simulated, would have saved us an hour.
- **`eth_estimateGas` starved our first guard config batch.** The account catches inner reverts, so the estimate settled on a limit at which the inner config work ran out of gas while the outer transaction succeeded. Nothing was applied, and only `waitForTransactionAndAssertInner` caught it. An explicit limit per batch (`configure gas=80000000`) fixed it. The SDK could refuse to estimate config batches, or add headroom for the inner call.
- **What worked first time:** the role batch, `resolveHandlerForSelectors` once the guard batch had landed, `flowReadiness` (every flow OPEN after `configure`), `executeWithTimeLock` requests (freeze txId 4, `EvaluatorRegistry.remove` txIds 5 and 6), and reading pending requests with a `readAs` sender.

## Builder Feedback Form

- [ ] **TODO (human):** complete the Bloxchain Builder Feedback Form with the repo URL and a link to this file. Then tick this box and the matching line in `README.md`. Not done yet.
