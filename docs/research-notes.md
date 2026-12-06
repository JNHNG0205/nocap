# Research notes: ENSv2, Tachi, Bloxchain (TRD 16)

*Checked 2026-12-04. Verify again before relying on any address. All three ETHGlobal prize pages returned 403, so the prize text is not verified here.*

## 1. ENSv2 (TRD 16.1, TRD 7)

**Status:** ENSv2 is live on Sepolia, and the Universal Resolver uses it. ENSv1 Sepolia is now legacy. ENS has reset its Sepolia contracts before, so read addresses from the docs and never hard-code them. Source: https://docs.ens.domains/learn/deployments

**Sepolia addresses** (from the docs, contracts-v2 @ 5026725d):
- ETHRegistry `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4`
- ETHRegistrar `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3`
- VerifiableFactory `0xda70306c98e97ece36f997a21368e53298572991`
- UserRegistryImpl `0x0822d199699f0a9d378617817a1439663234a126`
- PermissionedResolverImpl `0x115eb53f0c60696633855f90b138178fb40b2b2c`
- UniversalResolver proxy `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`

**Subnames** (https://docs.ens.domains/ensv2/subnames):
- Register `nocap.eth` through ETHRegistrar (commit-reveal).
- Deploy a UserRegistry proxy with VerifiableFactory and attach it with `setSubregistry`.
- Register each label with an owner, resolver, expiry and role bitmap. Each subname is an ERC-1155 token.
- ENS ships no production subname registrar. The NoCap key can call `register` directly, so no registrar contract is needed.
- **Prune:** call `unregister(id)`, which needs `ROLE_UNREGISTER`. This does not delete resolver records, so also unlink or clear the records.

**Enhanced Access Control on PermissionedResolver** (https://docs.ens.domains/ensv2/permissioned-resolver):
- Roles:
  - `ROLE_SET_TEXT = 1<<4`
  - `ROLE_SET_DATA = 1<<24`
  - `ROLE_LINK = 1<<28`
  - `ROLE_UPGRADE = 1<<124`
  - admin role = role << 128
- Per-key grant: `grantSetterRoles(abi.encodeCall(setText, (name, key, "")), account)`. The resource is `keccak256(key)`.
- Root grant: `grantRootRoles`. Revoke: `revokeRoles` or `revokeRootRoles`.
- `grantRoles` always reverts.
- Writes take the DNS-encoded name: `setText(name,key,value)`, `setData(name,key,value)`.
- Third-party blogs use `authorizeTextRoles`. The current docs use `grantSetterRoles`, so check the ABI of the deployment.

**How to make the audit records auditor-only (TRD 7.3):**
1. The agent gets per-key grants only on its own keys, never root `ROLE_SET_TEXT` or `ROLE_SET_DATA`.
2. The agent's subname role bitmap leaves out `ROLE_SET_RESOLVER`. Otherwise the agent could point its name at a resolver it controls.
3. The auditor gets per-key grants on `real-customers`, `audited-profit` and `audit-link`.
4. The parent (NoCap) keeps admin power. That is acceptable because the requirement is "only NoCap", but write it down. A permanent lock means renouncing the admin, LINK and UPGRADE roles (see the docs section "locking a record type permanently").
5. ⚠ The resource is the key and not the name. On a resolver shared by all agents, a per-key grant would let agent A write agent B's records. Use **one PermissionedResolver per agent** (a VerifiableFactory proxy). Verify this on Sepolia.

So the fallback in TRD 7.3 is probably not needed.

**ENSIPs** (all are still drafts; https://docs.ens.domains/ensip):

| ENSIP | Key | Type | Value |
|---|---|---|---|
| 25 | `agent-registration[<ERC-7930 registry>][<agentId>]` | text | `"1"` |
| 26 | `agent-context` | text | Any format (we use JSON: tags + schema) |
| 26 | `agent-endpoint[mcp\|a2a\|web]` | text | URL |
| 28 | `accounts[<chainId>]` | **data** (ENSIP-24) | `abi.encode(address[])` as words |
| 28 | `accounts[<chainId>][<addr>]` | **data** (ENSIP-24) | `abi.encode(uint256 expiresAt, bytes sig)` |
| 31 | `payment-preference` | **data** (ENSIP-24) | Concatenated ERC-7930 entries |

- ENSIP-28 consent is EIP-712, with domain `"ENS Name Owned Accounts"`, `"1"`, chainId 11155111. `expiresAt` must be within two years.
- ENSIP-28 and ENSIP-31 are data records, so they need `ROLE_SET_DATA` per key, not text roles.

**Reading:** viem `getEnsText` and `getEnsAddress` work unchanged through the Universal Resolver. Reading data records (ENSIP-24) needs a direct resolver call. Not yet checked.

## 2. Tachi on Bitcoin Signet (TRD 16.3, TRD 2.1)

**Status:** The EVM is live on Signet. The live node `rpc-signet.tachibtc.com/tachi_nodeInfo` reports the `evm` feature active since height 1571400 (node v0.39.0).

**Endpoints:**
- RPC: `https://rpc-signet.tachibtc.com`. This is **not** standard Ethereum JSON-RPC: it is REST under `/tachi_*`.
- EVM chain id: `1413695561` (`0x54434849`)
- Explorer: `https://signet.tachibtcscan.com/tx/<hash>` and `/address/<0x…>`

**Deploying (Foundry can't deploy directly):**
1. Compile with `forge build`.
2. Deploy and call with `@tachibtc/tachi-sdk-ts`:
   - `evmCall` to simulate and get the gas
   - `getEvmNonce`
   - `buildDeployTx` or `buildCallTx`
   - `signEVMTx` (BIP-340 Schnorr)
   - `sendEvmTx`
   - poll `getEvmReceipt`

Reference project: https://github.com/helenn-szn/bindr (`scripts/deploy.ts`, `scripts/tachi.ts`).

**Keys:** One secp256k1 key does both jobs. The x-only pubkey owns the VTXOs, and the EVM address is derived from the even-Y point (`evmAddressFromPubKey`).

**Gas:** Gas is paid in sats from VTXOs, at a `gasPrice` of 1 millisat per gas. To fund it, take signet BTC from a faucet and deposit it through the Taurus vault (`@tachibtc/taurus-vault-core`). The faucet URL was not found. bindr spent about 5–6k sats on 10 deploys.

**Limits that matter to us:**
- **1,000,000 gas per tx, including deploys.** The ERC-8004 reference registries and the Escrow must each fit. Check their sizes early.
- No native value: balances are 0 and value transfers fail. ERC-20 tokens are fine, and our escrow uses Mock USDC anyway.
- Each tx needs its own VTXO input that isn't already pending. There are at most 16 queued txs per sender. Send txs one after another.
- Logs: `getEvmLogs({heights, address, topics})`. Receipts carry `log_index`, `height` and `block_time`.
- A reverted tx (status 0) still costs gas and uses the nonce.
- PUSH0 works and OpenZeppelin 5.4 deploys fine. The exact Solidity and precompile support isn't documented.

**From docs.tachibtc.com/evm:**
- The EVM runs **Cancun**. Set `evm_version = "cancun"` in foundry.toml, because solc 0.8.30+ targets Prague by default.
- A transaction costs `gasLimit × gasPrice / 1000` sats.
- `evmCall` is rate-limited to about 60 calls a minute per IP.

**Other resources:**
- Faucet: https://faucet.tachibtc.com/signet
- Remix IDE: https://remix.tachibtc.com/
- MCP: https://mcp-signet.tachibtc.com/

**Impact:** The evaluator also needs to call `complete`/`reject` on Tachi through the SDK. The agent tools need a separate Tachi transport, because viem can only encode the calls. The Tachi demo also needs its own discovery path through ERC-8004 metadata (TRD 2.1).

## 3. Bloxchain (TRD 16.4, TRD 9)

**Versions:** `@bloxchain/contracts` 2.0.0 and `@bloxchain/sdk` 2.0.2 (MPL-2.0, viem ^2.49.4 peer).

**Official addresses** (catalog `createx-v1.1.0`, same on every chain; read them from `official-deployed-addresses.json` with `getOfficialBasicMint`):
- BasicFactory `0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8`
- Sepolia needs `basicFactorySendGasLimit(network)` (100M).

**Create the account:**
- Call `BasicFactory.cloneBlox({ initialOwner, broadcaster, recovery, timeLockPeriodSec })`, then read the address with `cloneAddressFromReceipt`.
- The owner must be an EOA.
- Owner, Broadcaster and Recovery must be three distinct addresses.
- A new account refuses every call until a guard batch and a role batch have run.

**Allowing a target function:**
1. Guard batch (`guardConfigBatchRequestAndApprove`): `REGISTER_FUNCTION` (signature, `uint8[] actions`) and `ADD_TARGET_TO_WHITELIST(selector, target)`.
2. Role batch (`roleConfigBatchRequestAndApprove`): `CREATE_ROLE`, `ADD_WALLET` and `ADD_FUNCTION_TO_ROLE(roleHash, {selector, grantedActionsBitmap, handlerForSelectors})`.
3. Check the setup with `flowReadiness`.

**TxAction bits:**

| Bit | Action |
|---|---|
| 0 | `EXECUTE_TIME_DELAY_REQUEST` |
| 1 | `_APPROVE` |
| 2 | `_CANCEL` |
| 3–8 | Meta-tx variants. These skip the time-lock, so never grant them for the sensitive selectors. |

**Time-locked call:**
- Request: `executeWithTimeLock(target, value, selector, params, gasLimit, opType)`, then read the `txId` from the receipt.
- Execute: `approveTimeLockExecution(txId)` (executes in the same tx).
- Cancel: the step exists but its SDK name is unverified.

**Our roles:**
- The TRD's "Evaluator" role holds REQUEST.
- Executor holds APPROVE and CANCEL.
- Check `getActiveRolePermissions`: the Owner may be a default approver, and if so remove it.

**Reverts we can show:**
- Early execution: `BeforeReleaseTime(releaseTime, now)`
- Wrong role: `NoPermission(caller)`
- Target not allowed: `TargetNotWhitelisted`
- ⚠ An inner call can be recorded as `FAILED` while the outer receipt shows success. Use `waitForTransactionAndAssertInner` and `readInnerOutcomes`.

**Confirmed in the source** (`contracts/account/BasicAccount.sol` on main):
- `MIN_TIME_LOCK_PERIOD = 1 days` and `MAX_TIME_LOCK_PERIOD = 90 days`, checked in `initialize` and in `_updateTimeLockPeriod`.
- BasicAccount is the only template in the official catalog, and the factory always clones it. TestAccount has no official address.
- Cancel: `GuardController.cancelTimeLockExecution(txId)` needs `EXECUTE_TIME_DELAY_CANCEL`. By default only OWNER has it. It works on any PENDING request, whether or not the release time has passed.
- Role, guard and time-lock changes are only possible as a meta-tx: the owner signs and the broadcaster submits. They have no delayed path, and "the releaseTime is intentionally NOT enforced on this path".
- Only ownership transfer and broadcaster updates have a delayed path.

**Freezing the admin keys** (from the source on main @ a7fd898):
- Ownership can only move to the **recovery** address. Only the recovery key can request it (`transferOwnershipRequest`). Owner or recovery approves after the time-lock, and only recovery can cancel.
- Zero addresses are rejected everywhere (`validateNotZeroAddress`). So "transfer ownership to nobody" is impossible.
- A broadcaster change is time-locked: `updateBroadcasterRequest`, then after the lock `updateBroadcasterDelayedApproval`. Only the owner can request, approve or cancel it.
- Every config change needs the owner to sign **and** a broadcaster to submit: roles, guard, time-lock length, and recovery. So replacing the only broadcaster with an unusable address (`0x…dEaD`) freezes all config. To undo the freeze, the owner has to request a new broadcaster in public and wait the time-lock.
- Permission checks are dual (`_validateExecutionAndHandlerPermissions`). The caller needs the action on the GuardController handler selector **and** on the target selector. The owner's default grants cover only the handler selectors. So the owner can't call our contracts unless we grant it our selectors.
- Function permissions can be added to custom roles, protected schemas included. So Executor can be granted `EXECUTE_TIME_DELAY_CANCEL`.
- Meta-tx replay protection: a per-signer sequential nonce, plus a deadline, chainId and handler-contract binding.

**Conflicts with the TRD:**
1. **Minimum time-lock is 1 day.** The prize requires the official addresses, so we can't go shorter. Plan: the demo requests the slash at least a day before recording. Tests use a Sepolia fork with `vm.warp`.
2. **Admin changes can't be time-locked.** TRD 9.2 says "Admin … itself time-locked", and Bloxchain has no way to do that. What it does have is two keys: the owner signs and a different broadcaster address submits.
3. **The guard only checks (target, selector).** Our contracts must enforce `msg.sender == governanceAccount` themselves, plus amount limits.
4. **The Bloxchain request is the slash proposal.** SellerStake can't see the Bloxchain time-lock, so a dispute (TRD 9.4 `disputeSlash`) should simply record the dispute. The Executor then cancels through governance.
