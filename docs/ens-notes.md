# ENS notes (TRD 16.1 verification)

Checked 2026-12-04. Owner: E.

## ENSv2 on Sepolia: usable, so no TRD 7.3 fallback needed
- Addresses: `packages/shared/src/ens/addresses.ts` (from docs.ens.domains/learn/deployments, contracts-v2 commit 5026725d). `pnpm --filter @nocap/shared ens check` confirms all have code on-chain.
- `nocap.eth` is **available** on the ENSv2 ETHRegistry (`getState` status 0).
- RPC: thirdweb's public Sepolia RPC (viem default) works; 1rpc/drpc free tiers refuse Sepolia. Set `SEPOLIA_RPC_URL` for anything heavy.
- Reads: viem `getEnsText` works unchanged through the Universal Resolver. Don't hard-code the UR.
- Writes: `PermissionedResolver.setText(bytes dnsName, string key, string value)` (DNS-encoded name, not namehash); batch with `multicall(bytes[])`.

## Enhanced Access Control: how TRD 7.3 maps onto it
- Roles on a PermissionedResolver apply to **every name that resolver serves**. There is no per-name scoping.
- So: **one PermissionedResolver per agent**, deployed by NoCap via `VerifiableFactory.deployProxy`. NoCap holds the admin roles.
- Agent: `grantSetterRoles(setText('0x', key, ''), agent)` for its own keys only (`agent-context`, `agent-endpoint[*]`, `nocap.*`, ENSIP-25 key).
- Auditor: the same, for `real-customers`, `audited-profit` and `audit-link` only. The agent holds no root `ROLE_SET_TEXT`, so writing an audit key reverts with `EACUnauthorizedAccountRoles`. That revert is our on-chain demo of 7.3.
- `ROLE_SET_TEXT = 1 << 4`, `ROLE_SET_DATA = 1 << 24`, admin = role << 128. Generic `grantRoles()` is disabled on the resolver.

## Setup scripts (`pnpm --filter @nocap/shared ens:setup …`)
ABIs come from ENS's own `@ensdomains/ensjs-abi` (5.0.6). Without `PRIVATE_KEY` each step is simulated against Sepolia and printed, and nothing is sent.

| Command | What it does |
|---|---|
| `parent` | Deploy the UserRegistry for `*.nocap.eth` (admin holds every role); mint and approve Mock USDC (registration costs 8 Mock USDC, minted free); commit, wait out the commitment age, `register`; `setParent` |
| `agent <label> <addr>` | Deploy the agent's own PermissionedResolver (addr record = agent, written at init); one multicall of grants; mint `<label>.nocap.eth` to the agent with `roleBitmap 0` |
| `grant-text <label> <addr> <key…>` | Extra text keys later, e.g. the ENSIP-25 key once A's ERC-8004 ID exists |
| `acl <label> <addr>` | Read-only check of TRD 7.3: the agent writing `audited-profit` must revert, the auditor's write must pass |

- Grants on each agent's resolver: the agent gets its five text keys plus root `ROLE_SET_DATA` (for ENSIP-28/31 data records); the auditor gets the three audit keys only.
- The agent owns its subname with **roleBitmap 0**, so it can't point its name at a resolver it controls (which would let it fake audit records). The admin keeps the roles to unregister proven fakes (TRD 7.1 pruning).
- Deployed proxy addresses are saved to `packages/shared/ens-deployments.json` (`ENS_STATE_FILE` to override), read from `ProxyDeployed` events. Commit it after the Sepolia run; it feeds the README address table.
- Env: `PRIVATE_KEY` (NoCap admin), `AUDITOR_ADDRESS` (defaults to the admin), `ADMIN_ADDRESS` (dry runs), `SEPOLIA_RPC_URL`.

## Spec mismatches with TRD 7.2: needs a team decision
1. **ENSIP-28 (owned accounts) and ENSIP-31 (payment preferences) are ENSIP-24 data records** (`setData` / `data(node,key)`), not text records.
   - ENSIP-28: `accounts[<chainId>]` = `abi.encode(address…)`; proof `accounts[<chainId>][<0xaccount>]` = `abi.encode(uint256 expiresAt, bytes sig)`; EIP-712 `Consent{bytes32 node,uint256 accountChainId,address account,uint256 expiresAt}`, domain "ENS Name Owned Accounts" v1, no verifyingContract. Auditor (B) reads this for the seller group (TRD 6.2).
   - ENSIP-31: `payment-preference` = concatenated ERC-7930 addresses.
2. **ENSIP-31 has no price field.** Decided 2026-12-04: price per job lives in the `agent-context` JSON (TRD 7.2 updated, change 14). Shape: `AgentContext` in `packages/shared/src/ens/keys.ts`. Because `specHash` covers `agent-context` at hire time (TRD 3.2), the agreed price is committed with every job.
3. ENSIP-25 needs the ERC-8004 registry as an **ERC-7930** address: `agent-registration[<7930 hex>][<agentId>]` = `"1"`. Depends on A's registry address.

All four ENSIPs are drafts.
