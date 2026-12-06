# Role C technical reference: evaluator, SellerStake, Bloxchain governance

*Dec 5 · implements `docs/superpowers/specs/2026-12-04-role-c-design.md`. That spec is the "what and why", and this file is the exact "how": file paths, signatures, storage, events, wire formats, keys, config and runbooks. The build plan (`docs/superpowers/plans/2026-12-05-role-c.md`) cites sections of this file as §N.*

---

## §1 Component map

```
                    ┌──────────────────────── packages/shared ───────────────────────────┐
                    │ crypto/delivery  crypto/spec-hash  agent-context  reason  ipfs    │
                    │ abi/escrow  abi/seller-stake  chain/{types,sepolia,tachi,…}       │
                    └───────▲───────────────────▲──────────────────────▲────────────────┘
                            │                   │                      │
   seller tool (D) ──POST /reveal──▶ services/evaluator ──complete/reject──▶ Escrow (A)
                                     watcher · store · core · llm · server     Sepolia + Tachi
                                                                    │
   hunter ──submitLink──▶ contracts/SellerStake ◀──executeSlash── Bloxchain BasicAccount (Sepolia)
                          (Governed)                               ▲ request / approve / cancel
                                                                   │
                                           services/governance (SDK scripts + CLI)
```

| Path | Owner | Purpose |
|---|---|---|
| `packages/shared/src/crypto/delivery.ts` | C (format shared with D) | Delivery encryption, TRD 4 / spec 1.1 |
| `packages/shared/src/crypto/spec-hash.ts` | C (shared with A, D) | `specHash`, spec 1.2 |
| `packages/shared/src/agent-context.ts` | C (shape agreed with D, E) | `agent-context` type and parser |
| `packages/shared/src/reason.ts` | C | `reason.json` canonical bytes, `reasonHash`, CID |
| `packages/shared/src/ipfs.ts` | C (used by B, D) | Raw-block put and gateway get |
| `packages/shared/src/abi/escrow.ts` | A, provisional copy by C | Escrow ABI (§5) |
| `packages/shared/src/abi/SellerStake.json` | C (generated) | `forge inspect` output |
| `packages/shared/src/chain/*` | C (used by A, B, D) | `ChainClient` for Sepolia and Tachi (§4) |
| `contracts/src/governance/Governed.sol` | C (inherited by A's contracts) | `onlyGovernance`, `setGovernance` (§6.1) |
| `contracts/src/interfaces/IBurnableERC20.sol` | C | IERC20 subset (`transfer`, `transferFrom`, `balanceOf`, `decimals`); MockUSDC has no burn |
| `contracts/src/SellerStake.sol` | C | Stake, challenge, slash (§6.2) |
| `services/governance/` | C | Bloxchain account setup, freeze and actions (§7) |
| `services/evaluator/` | C | Evaluator service (§8) |

`services/governance` is a new workspace package. It isn't in the CLAUDE.md layout, but it fits the existing `services/*` glob.

---

## §2 Toolchain

| Item | Value |
|---|---|
| Node | 24.x (has `node:sqlite` and type stripping; we still run TS with `tsx`) |
| pnpm | 12.26.0 (root `packageManager`) |
| Test runner | `vitest` in every TS package, `"test": "vitest run"` |
| TS config | root `tsconfig.base.json`: `target ES2023`, `module NodeNext`, `moduleResolution NodeNext`, `strict true`, `noEmit true` |
| Internal imports | `@nocap/shared` is `workspace:*`, with `"exports": { ".": "./src/index.ts" }`. No build step |
| Foundry | forge 1.7.1, ~~`solc = "0.8.30"`, `evm_version = "cancun"`~~ superseded by role A's foundry.toml: 0.8.24, shanghai, via_ir |
| Solidity deps | `forge-std` only. No OpenZeppelin |

Libraries (pin the latest at install time):

| Package | Used for |
|---|---|
| `viem` | ABI, Sepolia RPC, keccak, addresses |
| `@noble/curves`, `@noble/hashes`, `@noble/ciphers` | x25519, HKDF-SHA256, sha256, keccak_256, XChaCha20-Poly1305 |
| `multiformats` | CIDv1 raw/sha256 |
| `@tachibtc/tachi-sdk-ts` | Tachi transport |
| `ajv` | Format check (JSON Schema draft 2020-12, via `ajv/dist/2020`) |
| `@anthropic-ai/sdk` | Relevance judge |
| `@bloxchain/sdk` ^2.0.2, `@bloxchain/contracts` ^2.0.0 | Governance |

Before writing code against any of these, check the current API with Context7 (for Claude, use the `claude-api` skill). The signatures in this file are **ours**. Library call names are only hints.

---

## §3 Wire formats (frozen, `version 1`)

### §3.1 Delivery encryption
```
ephPub = X25519.getPublicKey(ephPriv)
shared = X25519(ephPriv, buyerPub)                                   32 B
key    = HKDF-SHA256(ikm=shared, salt=empty(0 B), info=utf8("nocap-v1") ‖ ephPub ‖ buyerPub, L=32)
aad    = uint256BE(chainId) ‖ escrow(20 B) ‖ uint256BE(jobId)        84 B
ct     = XChaCha20-Poly1305(key, nonce(24 B), plaintext, aad)        len(plaintext)+16
blob   = 0x01 ‖ ephPub(32) ‖ nonce(24) ‖ ct
ciphertextHash = keccak256(blob)
```
- `plaintext` is the UTF-8 bytes of the deliverable string.
- `buyerPub` is the on-chain `buyerEncKey`. It must be exactly 32 bytes; anything else counts as bad input.
- Test vectors live in `packages/shared/test/vectors/delivery-v1.json`. D's implementation must reproduce them byte for byte.

### §3.2 specHash
```
specHash = keccak256(abi.encode(bytes32 keccak256(utf8(request)), bytes32 keccak256(utf8(agentContext))))
```

### §3.3 agent-context (ENS text `agent-context` on Sepolia; ERC-8004 metadata on Tachi)
```json
{ "capabilities": ["weather.forecast"], "outputSchema": { "$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object", "...": "..." } }
```
- `capabilities` is a non-empty `string[]`. `outputSchema` must be an object Ajv can compile.
- The deliverable must parse with `JSON.parse`. If it doesn't, that's a format reject.

### §3.4 reason.json
Canonical bytes: keys sorted at every depth, no whitespace, UTF-8. Every number is a decimal **string**; JSON numbers never appear.
```json
{
  "version": "nocap-reason-v1",
  "chainId": "11155111", "escrow": "0x…", "jobId": "12",
  "evaluator": "0x…", "code": "git:<commit>",
  "verdict": "complete" | "reject",
  "rejectCode": null | "NO_VALID_REVEAL" | "UNAVAILABLE" | "FORMAT" | "RELEVANCE_FAIL" | "RELEVANCE_UNSURE",
  "checks": {
    "availability": { "ok": true,  "cid": "…", "ciphertextHash": "0x…" },
    "integrity":    { "ok": true,  "specHash": "0x…", "ciphertextHash": "0x…" } | null,
    "format":       { "ok": true,  "errors": [ { "schemaPath": "#/properties/tempC/type", "keyword": "type", "message": "must be number" } ] } | null,
    "relevance":    { "verdict": "pass"|"fail"|"unsure", "reason": "…", "model": "…", "promptVersion": "0x…", "raw": "…" } | null
  }
}
```
- A check that never ran is `null`.
- Format errors keep only `schemaPath` (the failing rule in the seller's public schema), `keyword` and `message`. `instancePath` is not recorded because it can name buyer-only deliverable keys, and no `data` field is allowed because it would leak plaintext. For keywords whose Ajv text can embed an instance key (`propertyNames`, `additionalProperties`, `unevaluatedProperties`, `patternProperties`, `dependencies`, `dependentRequired`) the message is fixed text, `<keyword> rule failed`. Decision: schemaPath instead of instancePath.
- `relevance.raw` is the model's JSON reply only. The prompt (§8.5) tells the model not to quote the deliverable.
- `reasonHash = sha256(canonical bytes)`.
- `cid = CIDv1(codec raw 0x55, multihash(sha2-256 0x12, 32 B, reasonHash))`, base32 (`bafkrei…`).

---

## §4 Shared chain module (`packages/shared/src/chain/`)

```ts
export type Hex = `0x${string}`
export interface LogFilter { address: Hex; topics?: (Hex | null)[]; fromBlock: bigint; toBlock: bigint }
export interface Log { address: Hex; topics: Hex[]; data: Hex; blockNumber: bigint; txHash: Hex; logIndex: number }
export interface Receipt { txHash: Hex; status: 'success' | 'reverted'; blockNumber: bigint; contractAddress?: Hex }
export interface Signer { privateKey: Hex }                     // one secp256k1 key; the client derives the address per chain
export class TxFailedError extends Error { receipt: Receipt }

export interface ChainClient {
  readonly chainId: bigint
  readonly name: 'sepolia' | 'tachi-signet'
  latestBlock(): Promise<bigint>                                // Tachi: latest height
  getLogs(f: LogFilter): Promise<Log[]>                         // sorted by (blockNumber, logIndex)
  call(to: Hex, data: Hex): Promise<Hex>
  send(to: Hex | null, data: Hex, signer: Signer): Promise<Receipt>  // to=null deploys; throws TxFailedError unless status success
  addressOf(signer: Signer): Hex
  explorerTx(hash: Hex): string
}
export function createSepoliaClient(opts: { rpcUrl: string }): ChainClient
export function createTachiClient(opts: { baseUrl: string; sdk?: TachiSdkLike; callsPerMinute?: number }): ChainClient
```
Compared with the interface you proposed, I added `latestBlock` (the watcher needs it), `addressOf` (Tachi's even-Y address), `explorerTx` (so every screen links to an explorer), `name`, and `to: null` for deploys.

| Behaviour | Sepolia (`sepolia.ts`) | Tachi (`tachi.ts`) |
|---|---|---|
| Transport | viem public and wallet clients | `TachiClient({ baseUrl })`, default `https://rpc-signet.tachibtc.com` |
| Signing | ECDSA (viem account) | BIP-340 Schnorr via `signEVMTx(tx, h => schnorr.sign(h, priv))` |
| Address | `privateKeyToAddress` | SDK `evmAddressFromPubKey(xonlyPub)` (even-Y). **Can differ from the Sepolia address** |
| Gas | viem estimate | `ceil(evmCall(...).gas_used × 1.2)`, capped at `1_000_000`, `gasPrice 1n` |
| Ordering | viem nonce manager | per-signer FIFO queue: next `send` starts only after the previous receipt is final. Nonce from `getEvmNonce` |
| Inputs | — | each tx spends a VTXO that isn't already pending (`getAddressVtxos`) |
| Read budget | none | token bucket, `callsPerMinute` default 50, shared by `call` and gas simulation |
| Success | `receipt.status === 'success'` | poll `getEvmReceipt(evmTxHash(signed))` until found. Success means `status === 1`, never the HTTP code or `result.code` |
| Explorer | `https://sepolia.etherscan.io/tx/<hash>` | `https://signet.tachibtcscan.com/tx/<hash>` |
| Chain ID | `11155111n` | `1413695561n` (`0x54434849`) |

`TachiSdkLike` is the small subset of the SDK we call. It's injectable so tests can pass a fake.

---

## §5 Escrow ABI the evaluator depends on (role A's deployed `contracts/src/Escrow.sol`)

```solidity
enum State { None, Funded, Submitted, UnderEvaluation, Completed, Rejected, Refunded }   // uint8 0..6
mapping(uint256 => Job) public jobs;   // public getter `jobs(jobId)`, 11 fields, in this order:
// buyer, seller, evaluator, amount, specHash, ciphertextHash,
// expiry, confirmDeadline, evalDeadline, finalDeadline, state
function complete(uint256 jobId, bytes32 reasonHash) external;
function reject(uint256 jobId, bytes32 reasonHash) external;
event JobFunded(uint256 indexed jobId, address indexed buyer, address indexed seller, address evaluator,
                uint256 amount, uint64 expiry, bytes32 specHash, bytes buyerEncKey);
event JobSubmitted(uint256 indexed jobId, string deliveryCid, bytes32 ciphertextHash, uint64 confirmDeadline);
event EvaluationRequested(uint256 indexed jobId, uint64 evalDeadline, uint64 finalDeadline);
event JobCompleted(uint256 indexed jobId, address indexed by, bytes32 reasonHash);
event JobRejected(uint256 indexed jobId, address indexed evaluator, bytes32 reasonHash);
event JobRefunded(uint256 indexed jobId, RefundReason reason);
```
- `buyerEncKey` and `deliveryCid` are not in storage and not in `jobs()`. Read `buyerEncKey` from `JobFunded` and `deliveryCid` from `JobSubmitted`.
- The ABI subset the evaluator uses is `packages/shared/src/abi/escrow.ts` (`escrowAbi`), checked against `forge inspect` output by `test/abi.test.ts`.
- The rest comes from TRD 3.3/3.4. Decision: `jobs()` replaces `getJob` (TRD 3.3).

---

## §6 Contracts

Toolchain: superseded by role A's foundry.toml: 0.8.24, shanghai, via_ir (pragmas are `^0.8.24`).

### §6.1 `Governed` (`contracts/src/governance/Governed.sol`)
```solidity
abstract contract Governed {
  address public governance;
  event GovernanceChanged(address indexed previous, address indexed next);
  error NotGovernance(address caller);
  error ZeroGovernance();
  constructor(address governance_);                 // reverts ZeroGovernance on 0
  modifier onlyGovernance();                        // reverts NotGovernance(msg.sender)
  function setGovernance(address next) external onlyGovernance;   // 0 → ZeroGovernance; emits GovernanceChanged
}
```
Deploy order on Sepolia: mint the account (§7.3), then deploy the targets with `governance_ = account`, then configure. There's no hand-off step.

### §6.2 `SellerStake` (`contracts/src/SellerStake.sol`, `is Governed`)

Constructor:
```solidity
constructor(IBurnableERC20 token, address governance_, uint256 challengeBond, uint64 challengeTtl,
            uint64 withdrawDelay, uint16 slashMultiple, uint16 challengerShareBps)
```
- All parameters are `immutable`.
- Checks: `challengerShareBps ≤ 10_000`, `slashMultiple ≥ 1`, `challengeTtl > 0`.
- Demo values (from `config/audit-config.json` where it has them):
  - `slashMultiple 5`
  - `challengerShareBps 2000`
  - `challengeTtl 3 days`
  - `withdrawDelay 1 days`
  - `challengeBond = 1 × 10**token.decimals()`

Storage:
```solidity
enum ChallengeStatus { None, Open, Executed, Expired }
struct Challenge { address seller; address buyer; address challenger; uint256 fakeAmount; uint256 bond; uint64 expiresAt; ChallengeStatus status; }
struct WithdrawRequest { uint256 amount; uint64 readyAt; }
mapping(address => uint256) public stakeOf;
mapping(address => uint256) public openChallenges;      // count of status==Open (expired-but-unclosed still counts)
mapping(address => WithdrawRequest) public withdrawRequestOf;
mapping(uint256 => Challenge) public challenges;        // ids start at 1
uint256 public nextChallengeId;
```

| Function | Caller | Checks (revert) | Effects | Event |
|---|---|---|---|---|
| `stake(uint256 amount)` | anyone, for self | `amount>0` (`ZeroAmount`) | `transferFrom` in, `stakeOf += amount` | `Staked(seller, amount, newStake)` |
| `requestWithdraw(uint256 amount)` | seller | `amount>0`, `amount ≤ stakeOf` (`ExceedsStake`) | overwrites the request, `readyAt = now + withdrawDelay` | `WithdrawRequested(seller, amount, readyAt)` |
| `withdraw()` | seller | request exists (`NoWithdrawRequest`), `now ≥ readyAt` (`WithdrawNotReady(readyAt)`), `openChallenges==0` (`OpenChallenges(count)`) | pays `min(req.amount, stakeOf)`, deletes the request | `Withdrawn(seller, paid)` |
| `submitLink(address seller, address buyer, string evidenceCid, uint256 fakeAmount)` | anyone | `stakeOf[seller]>0` (`NoStake`), `bytes(evidenceCid).length>0` (`EmptyEvidence`), `fakeAmount>0` | pulls `challengeBond`, creates challenge Open with `expiresAt = now + challengeTtl`, `openChallenges++` | `LinkSubmitted(id, seller, buyer, challenger, fakeAmount, evidenceCid, expiresAt)` |
| `disputeSlash(uint256 id, string evidenceCid)` | that challenge's seller | `NotChallengeSeller`, Open (`ChallengeNotOpen`), `now < expiresAt` (`ChallengeIsExpired`), `EmptyEvidence` | none | `SlashDisputed(id, seller, evidenceCid)` |
| `executeSlash(uint256 id, uint256 amount)` | `onlyGovernance` | Open, not expired, `amount>0`, `amount ≤ slashMultiple × fakeAmount` (`AmountExceedsCap(amount, cap)`), `stakeOf[seller]>0` (`NoStake`) | `slashed = min(amount, stakeOf)`, `reward = slashed × bps / 10_000`, `stakeOf -= slashed`, pay `reward + bond` to challenger, `token.transfer(BURN, slashed − reward)` (skipped when 0; `TransferFailed` on a false return), status Executed, `openChallenges--` | `SlashExecuted(id, seller, buyer, challenger, slashed, reward, burned)` |
| `closeExpired(uint256 id)` | anyone | Open, `now ≥ expiresAt` (`ChallengeNotExpired`) | status Expired, bond to seller, `openChallenges--` | `ChallengeExpired(id, seller, bond)` |
| `setGovernance(address)` | inherited | | | |

- **My call:** `executeSlash` clamps to the remaining stake instead of reverting. If two slashes are pending, executing the first must not make the second fail after its 1-day wait. The result still respects the spec's `amount ≤ min(5 × fake, stake)`.
- `withdraw` counts expired-but-unclosed challenges as open. The seller calls `closeExpired` first, and gets the bond for doing it.

`BURN` is `address public constant BURN = 0x000000000000000000000000000000000000dEaD`. Role A's `MockUSDC` has no `burn`, so the slashed remainder goes to BURN and the `SlashExecuted.burned` field is the amount sent there (TRD 9.4). State is written before the external transfers.

`IBurnableERC20` is just `IERC20` (`transfer`, `transferFrom`, `balanceOf`, `decimals`). The name is kept; `burn` was removed.

### §6.3 `SeedList` and `Feedback` (role C, both `is Governed`)
```solidity
contract SeedList is Governed {
  bytes32 public seedListHash;
  uint64  public version;
  event SeedListUpdated(uint64 indexed version, bytes32 previousHash, bytes32 newHash);
  error ZeroHash();
  function update(bytes32 newHash) external onlyGovernance;   // zero hash reverts; version++; emits SeedListUpdated
}
contract Feedback is Governed {
  struct Override { uint8 outcome; uint64 overriddenAt; }
  address public immutable escrow;                             // the one Escrow whose jobIds this records; zero reverts ZeroEscrow
  mapping(uint256 => Override) public overrides;               // by jobId (of `escrow`)
  event FeedbackOverridden(uint256 indexed jobId, uint8 outcome);
  error BadOutcome(uint8 outcome);
  error ZeroEscrow();
  constructor(address governance_, address escrow_);
  function overrideOutcome(uint256 jobId, uint8 outcome) external onlyGovernance;   // 1 = Completed, 2 = Rejected, else BadOutcome
}
```
- `SeedList.update` is the only writer of `seedListHash`. The first update gives `version = 1` and `previousHash = 0x0`.
- `Feedback.overrideOutcome` (not `override`: a reserved Solidity keyword) stores `{outcome, overriddenAt = block.timestamp}` and emits `FeedbackOverridden`. It never moves funds and never touches Escrow state (TRD 3.6; invariant 2).
- Both inherit `Governed` (§6.1), so both get `setGovernance`.

---

## §7 Governance (`services/governance/`, Bloxchain on Sepolia)

### §7.1 Files
| File | Exports |
|---|---|
| `src/selectors.ts` | `TARGET_FUNCTIONS` (§7.2 signatures), `selectorOf(sig): Hex` |
| `src/permissions.ts` | `buildPermissionPlan(t: GovernedTargets, w: RoleWallets): PermissionPlan` (pure) |
| `src/account.ts` | `mintAccount`, `assertTargetsDeployed`, `registryHandover`, `applyPermissionPlan` (refuses a partial plan unless `{ allowPartial: true }`, test-only), `requestFreeze`, `approveFreeze`, `readiness` |
| `src/actions.ts` | `requestCall(role, target, data): Promise<{ txId, hash }>`, `approve(txId, gas?)`, `cancel(txId)`, `pending()`, `secondsToRelease(txId)`; `attemptApprove` / `attemptRequest`: send with no pre-flight simulation and explicit gas, so the rejection is **mined and reverts on chain**; require a reverted receipt that did not run out of gas, and decode the error by replaying the call at its block |
| `src/challenge.ts` | `linkEvidence(statement, buyer)`: checks `statementHash` against the content, refuses any buyer not `linked` with a non-empty path of well-formed hops; `submitChallenge`: pins that evidence file, approves the bond, `submitLink(seller, buyer, evidenceCid, fakeAmount)` with `fakeAmount` = the buyer's statement amount in token units; `slashableAmount`: `slashMultiple × fakeAmount`, refuses a challenge that is not open or expires before the time-lock ends |
| `src/cli.ts` | `tsx src/cli.ts <mint|registry-handover|configure|freeze-request|freeze-approve|challenge|request-slash|attempt|request-call|approve|cancel|status>`. `configure` runs once and needs all four targets (`sellerStake= evaluatorRegistry= seedList= feedback=`); it checks each is given and has code before any tx. `registry-handover evaluatorRegistry=0x…` prints the `handOverGovernance(account)` call role A's deployer must send and verifies `governance()`/`handedOver()`. Slash commands: §9.1 |
| `deployments/sepolia.json` | account address, targets, role wallets (addresses only), txIds, tx hashes, explorer links, a `note` per slash step (challenge id, evidence CID, decoded rejection). Committed |
| `test/permissions.test.ts`, `test/challenge.test.ts`, `test/fork.test.ts` | §11 |

The seller-side stake is D's agent tool `stakeSeller(ctx, { sellerStake, amount })` in `packages/agent-tools/src/teammates.ts`: it reads the token from SellerStake, checks the balance, approves, calls `stake` and returns `{ stakeTx, approveTx, newStake }`.

```ts
type GovernedTargets = { sellerStake: Hex; evaluatorRegistry?: Hex; seedList?: Hex; feedback?: Hex }   // optional only in the pure plan; configure requires all four (one-shot)
type RoleWallets     = { evaluator: Hex; admin: Hex; executor: Hex }
type RoleName        = 'NOCAP_EVALUATOR' | 'NOCAP_ADMIN' | 'NOCAP_EXECUTOR'
type FunctionReg     = { signature: string; selector: Hex; operationName: string; actions: TxAction[] }
type Grant           = { role: RoleName; selector: Hex; actions: TxAction[] }   // handlerForSelectors resolved by SDK helper at apply time
type PermissionPlan  = { functions: FunctionReg[]; whitelist: { selector: Hex; target: Hex }[]; roles: { name: RoleName; wallet: Hex; maxWallets: 1 }[]; grants: Grant[] }
```

### §7.2 Permission matrix (exact)

**Target functions:**

| Target | Signature | Requested by |
|---|---|---|
| SellerStake | `executeSlash(uint256,uint256)` | EVALUATOR |
| Feedback | `overrideOutcome(uint256,uint8)` (`override` is a Solidity keyword) | EVALUATOR |
| EvaluatorRegistry | `remove(address)` | EVALUATOR |
| EvaluatorRegistry | `add(address)` | ADMIN |
| SeedList | `update(bytes32)` | ADMIN |
| SellerStake, SeedList, Feedback | `setGovernance(address)` | ADMIN |

`setGovernance` has one selector, registered once and whitelisted on 3 targets: SellerStake, SeedList and Feedback. `EvaluatorRegistry` is role A's contract with a one-shot `handOverGovernance(account)`: after the handover to the governed account, the registry's governance can't be rotated (TRD 9.3, 15). It has no `setGovernance`, so it is not a `setGovernance` target.

**Grants.** Each one is applied to the **target selector and its handler selector**:

| Role | Target selectors | Handler | Actions |
|---|---|---|---|
| NOCAP_EVALUATOR | executeSlash, overrideOutcome, remove | `executeWithTimeLock` | `EXECUTE_TIME_DELAY_REQUEST` (0) |
| NOCAP_ADMIN | add, update, setGovernance | `executeWithTimeLock` | `EXECUTE_TIME_DELAY_REQUEST` (0) |
| NOCAP_EXECUTOR | all six | `approveTimeLockExecution` | `EXECUTE_TIME_DELAY_APPROVE` (1) |
| NOCAP_EXECUTOR | all six | `cancelTimeLockExecution` | `EXECUTE_TIME_DELAY_CANCEL` (2) |

Invariants that `buildPermissionPlan` must uphold (unit-tested):
- No grant contains actions 3–8 (meta).
- No role holds both REQUEST and APPROVE.
- The three wallets are distinct, and different from owner, broadcaster and recovery.
- Every whitelisted (selector, target) pair has a registered function.
- OWNER gets no grant on any target selector.

### §7.3 Account lifecycle
1. **Mint.** `BasicFactory.cloneBlox({ initialOwner, broadcaster, recovery, timeLockPeriodSec: 86_400n })`.
   - Factory address and gas limit come from `getOfficialBasicMint(network)` and `basicFactorySendGasLimit(network)`. Never hard-code them.
   - The owner key sends the transaction.
2. **Configure.** `guardConfigBatchRequestAndApprove` (REGISTER_FUNCTION, ADD_TARGET_TO_WHITELIST), then `roleConfigBatchRequestAndApprove` (CREATE_ROLE, ADD_WALLET, ADD_FUNCTION_TO_ROLE).
   - The owner signs, the broadcaster submits.
   - Every receipt goes through `waitForTransactionAndAssertInner`.
   - Finish with `flowReadiness` for every selector.
3. **Freeze.** The owner calls `updateBroadcasterRequest(0x000000000000000000000000000000000000dEaD, broadcaster)`. After the time-lock, the owner calls `updateBroadcasterDelayedApproval(txId)`.
4. **Use.** `requestCall` → `executeWithTimeLock(target, 0, selector, params, gasLimit, operationType)` → txId. Then `approve(txId)` → `approveTimeLockExecution`, or `cancel(txId)` → `cancelTimeLockExecution`.
5. **Rotate.** Mint a new account and configure it, then ADMIN requests `setGovernance(new)` on each of SellerStake, SeedList and Feedback, and EXECUTOR approves after the lock. The EvaluatorRegistry can't be rotated (§7.2).

### §7.4 Keys (all EOAs, all distinct, each held by a named teammate and recorded in `deployments/sepolia.json` by address only)

| Key | Env var | Used for |
|---|---|---|
| OWNER | `GOV_OWNER_KEY` | Mint, sign config, freeze request and approve |
| BROADCASTER | `GOV_BROADCASTER_KEY` | Submit config batches (setup only) |
| RECOVERY | `GOV_RECOVERY_KEY` | Never used. Disclosed |
| EVALUATOR role | `GOV_EVALUATOR_KEY` | Request slash, overrideOutcome, remove |
| ADMIN role | `GOV_ADMIN_KEY` | Request add, update, setGovernance |
| EXECUTOR role | `GOV_EXECUTOR_KEY` | Approve and cancel |
| Evaluator service main / backup | `EVALUATOR_MAIN_KEY`, `EVALUATOR_BACKUP_KEY` | `complete` / `reject` on both chains. Separate from the governance keys |
| Hunter (demo) | `DEMO_HUNTER_KEY` | `submitLink` |

Keys live in `.env` (gitignored). Only `.env.example` with empty values is committed.

### §7.5 Expected on-chain reverts (demo + tests)

| Attempt | Expected |
|---|---|
| EXECUTOR approves before `releaseTime` | `BeforeReleaseTime(releaseTime, now)` |
| EVALUATOR calls `approveTimeLockExecution` | `NoPermission(evaluatorWallet)` |
| ADMIN requests `executeSlash` | `NoPermission(adminWallet)` |
| EVALUATOR requests `executeSlash` on a non-whitelisted SellerStake | `TargetNotWhitelisted` (at request or approve, whichever Bloxchain checks first; the test records which) |
| Config batch after the freeze | Reverts in broadcaster validation (`msg.sender` isn't a broadcaster) |
| Mint with `timeLockPeriodSec < 86400` | Reverts at the factory as `OperationFailed`; the inner `InvalidTimeLockPeriod` is visible in the call trace |

---

## §8 Evaluator service (`services/evaluator/`)

### §8.1 Files and exports
| File | Exports |
|---|---|
| `src/config.ts` | `loadConfig(env): EvaluatorConfig` |
| `src/store.ts` | `openStore(path): Store` (`node:sqlite`) |
| `src/core/integrity.ts` | `checkReveal(job, ctx, reveal): RevealCheck` |
| `src/core/format.ts` | `checkFormat(agentContextRaw, deliverable): FormatCheck` |
| `src/core/evaluate.ts` | `evaluate(input, judge): Promise<Decision>`, `rejectDecision(code, input): Decision` |
| `src/core/schedule.ts` | `nextAction(now, job, keys, marginSec): Action` |
| `src/llm/prompt.ts` | `PROMPT_TEMPLATE`, `PROMPT_VERSION` (sha256 of the template, hex) |
| `src/llm/judge.ts` | `createClaudeJudge({ apiKey, model, client? }): Judge` |
| `src/availability.ts` | `checkAvailability(ipfs, cid, ciphertextHash): Promise<'ok'|'bad'|'pending'>` |
| `src/server.ts` | `createServer(deps): http.Server`, which handles `POST /reveal` and `GET /health` |
| `src/ratelimit.ts` | `createRateLimiter({ perMinute }): (ip) => boolean` |
| `src/watcher.ts` | `pollChain(chain, store, escrow): Promise<number>` |
| `src/verdict.ts` | `sendVerdict(chain, escrow, signer, decision, ipfs, store): Promise<Hex \| null>` (`null` = the job was already settled, nothing sent) |
| `src/main.ts` | wiring: a 10 s tick loop per chain plus the HTTP server |

Watcher: `pollChain` scans `EvaluationRequested` only up to `head − CONFIRMATIONS` (3 blocks: ~36 s on Sepolia, ~15 s on Tachi) and saves the cursor only after a range's `getLogs` succeeded. The public Sepolia RPC load-balances over nodes 1–3 blocks apart, and Tachi's `/tachi_evmLogs` returns `[]` for heights past its head, so a scan up to the reported head could pass an event the answering node didn't have yet (Sepolia job 4, 2026-12-06). For the same reason, a `jobs()` read below UnderEvaluation for a job whose `EvaluationRequested` we have seen means a lagging node: it throws, nothing is stored or purged, and the next tick retries.

Shared types:
```ts
type JobKey   = { chainId: bigint; escrow: Hex; jobId: bigint }
type JobView  = JobKey & { buyerEncKey: Hex; specHash: Hex; ciphertextHash: Hex; deliveryCid: string;
                assignedEvaluator: Hex; evalDeadline: bigint; finalDeadline: bigint; state: number }
// JobView is built from `jobs(jobId)` plus the JobFunded (buyerEncKey) and JobSubmitted (deliveryCid) logs (§5).
type Reveal   = { request: string; agentContext: string; deliverable: string; ephPriv: Hex; nonce: Hex }
type RevealCheck = { ok: true } | { ok: false; reason: 'bad-input' | 'spec-hash-mismatch' | 'ciphertext-mismatch' }
type FormatCheck = { ok: true } | { ok: false; errors: { schemaPath: string; keyword: string; message: string }[] }
type JudgeResult = { verdict: 'pass' | 'fail' | 'unsure'; reason: string; raw: string; model: string; promptVersion: Hex }
type Judge    = (request: string, deliverable: string) => Promise<JudgeResult>   // throws LlmUnavailableError on outage
type RejectCode = 'NO_VALID_REVEAL' | 'UNAVAILABLE' | 'FORMAT' | 'RELEVANCE_FAIL' | 'RELEVANCE_UNSURE'
type Decision = { outcome: 'complete' | 'reject'; reason: ReasonDoc /* §3.4 */ }
type Action   = { kind: 'done' } | { kind: 'wait' } | { kind: 'evaluate'; signer: 'main' | 'backup' }
              | { kind: 'reject'; code: 'NO_VALID_REVEAL' | 'UNAVAILABLE'; signer: 'main' | 'backup' }
```

### §8.2 Integrity rule (`checkReveal`)
- `bad-input` when:
  - `ephPriv` isn't 32 bytes, `nonce` isn't 24 bytes, or `buyerEncKey` isn't 32 bytes;
  - the job's state isn't UnderEvaluation.
- `spec-hash-mismatch`: `specHash(request, agentContext) ≠ job.specHash`.
- `ciphertext-mismatch`: `keccak256(encryptDelivery(...)) ≠ job.ciphertextHash`. This compares against the **on-chain hash**, so it doesn't need the IPFS blob and can run before the availability check finishes.
- A failure discards the reveal: nothing is stored and the job stays open.

### §8.3 Scheduling rule (`nextAction`)
Let `main`/`backup` be our two addresses on that chain and `assigned = job.assignedEvaluator`.
1. `state ≠ UnderEvaluation` → `done`.
2. **Window A** (`now < evalDeadline − margin`). We act only if `assigned ∈ {main, backup}`, using the signer equal to `assigned`.
3. **Window B** (`evalDeadline ≤ now < finalDeadline − margin`). Any of our keys may act. Use the one that **isn't** `assigned` (backup if main was assigned, otherwise main).
4. Outside both windows → `wait` before Window B, and `done` after it.
5. Inside a window:
   - `availability = bad` → `reject UNAVAILABLE`.
   - Valid reveal stored and `availability = ok` → `evaluate`.
   - Otherwise, if `now ≥ windowEnd − margin − tick` (the last tick of our window): no valid reveal → `reject NO_VALID_REVEAL`; availability still pending → `reject UNAVAILABLE`.
   - Otherwise → `wait`.

Margins: `MARGIN_SEC_SEPOLIA=60`, `MARGIN_SEC_TACHI=180`. The tick is 10 s.

### §8.4 Decision rule (`evaluate`)
1. Format fail → reject `FORMAT`. The judge isn't called.
2. Judge result:
   - `pass` → complete;
   - `fail` → reject `RELEVANCE_FAIL`;
   - `unsure` → reject `RELEVANCE_UNSURE`.
3. If the judge throws `LlmUnavailableError`, `evaluate` lets it propagate. The tick loop catches it and tries again next tick. **An outage never becomes a verdict.**

### §8.5 Judge (`llm/`)
- Provider: OpenRouter when `OPENROUTER_API_KEY` is set (default model `mistralai/mistral-small-3.2-24b-instruct`, JSON-schema output, temperature 0, routed only to providers that enforce the schema), else Anthropic (`claude-haiku-5-5`). Either is overridable with `EVALUATOR_MODEL`. Same rules for both: an API error is an outage, never a verdict; three malformed replies become `unsure`.
- Before coding, check with the `claude-api` skill which sampling parameters the model accepts, and whether structured output or JSON mode is available. Don't assume `temperature: 0`.
- Prompt (`PROMPT_TEMPLATE`):
  - Says it judges **relevance, not quality**.
  - Asks for exactly `{"verdict":"pass"|"fail"|"unsure","reason":"<≤200 chars, no quotes from the deliverable>"}`.
  - Pass rule: the deliverable attempts to answer this specific request.
  - Fail rule: it's off-topic or answers a different request.
  - Unsure rule: anything else.
- Request and deliverable go inside fenced tags, and the model is told to treat their contents as data.
- Parsing:
  - Strict `JSON.parse` plus shape check.
  - A malformed reply is retried twice. If it's still malformed, the result is `unsure` with reason `"malformed model output"`.
  - Network errors, 5xx, 429 or timeouts after 3 tries throw `LlmUnavailableError`.

### §8.6 HTTP API

`POST /reveal`:
- `Content-Type: application/json`, body ≤ 256 KiB.
- Body:
  ```json
  { "chainId": "11155111", "escrow": "0x…", "jobId": "12",
    "request": "…", "agentContext": "…", "deliverable": "…",
    "ephPriv": "0x<64 hex>", "nonce": "0x<48 hex>" }
  ```

| Status | Body | When |
|---|---|---|
| 202 | `{"status":"accepted"}` | Valid, stored |
| 200 | `{"status":"duplicate"}` | A valid reveal is already stored for this job |
| 409 | `{"status":"not-under-evaluation"}` | Job unknown to the store or not UnderEvaluation. **The seller tool retries**, because the watcher may not have seen the event yet |
| 422 | `{"status":"discarded","reason":"<RevealCheck.reason>"}` | Fails §8.2 |
| 400 | `{"status":"bad-request"}` | Malformed body |
| 429 | `{"status":"rate-limited"}` | More than 30 requests a minute from that IP |

`GET /health` → `200 {"ok":true,"chains":[{"name","lastBlock"}]}`.

### §8.7 Store schema (`node:sqlite`, file `EVALUATOR_DB`, gitignored by `*.sqlite`)
```sql
CREATE TABLE IF NOT EXISTS cursors (chain_id TEXT PRIMARY KEY, last_block TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
  chain_id TEXT, escrow TEXT, job_id TEXT,
  buyer_enc_key TEXT, spec_hash TEXT, ciphertext_hash TEXT, delivery_cid TEXT, assigned_evaluator TEXT,
  eval_deadline INTEGER, final_deadline INTEGER, state INTEGER,
  availability TEXT NOT NULL DEFAULT 'pending' CHECK (availability IN ('pending','ok','bad')),
  verdict_tx TEXT, PRIMARY KEY (chain_id, escrow, job_id));
CREATE TABLE IF NOT EXISTS reveals (
  chain_id TEXT, escrow TEXT, job_id TEXT, request TEXT, agent_context TEXT, deliverable TEXT,
  eph_priv TEXT, nonce TEXT, received_at INTEGER, PRIMARY KEY (chain_id, escrow, job_id));
```
- Only **valid** reveals are stored.
- After a verdict transaction succeeds, the evaluator sets `deliverable`, `eph_priv` and `request` to NULL (privacy).

### §8.8 Verdict sending (`sendVerdict`)
1. Re-read `jobs(jobId)`. If the state isn't UnderEvaluation, mark the job `done` and send nothing.
2. Encode the reason, then `ipfs.putRaw(bytes)`. Assert the returned CID equals `reasonCid(sha256(bytes))`.
3. `chain.send(escrow, encode(complete|reject, jobId, reasonHash), signer)`.
4. Store `verdict_tx` and the job's new state (Completed or Rejected, so the server refuses late reveals with 409), and purge the plaintext.

### §8.8a IPFS (`packages/shared/src/ipfs.ts`)
```ts
interface IpfsClient { putRaw(bytes: Uint8Array): Promise<string /*cid*/>; get(cid: string): Promise<Uint8Array> }
function createIpfsClient(opts: { apiUrl: string; gatewayUrl: string; fetch?: typeof fetch }): IpfsClient
```
- `putRaw`: `POST {apiUrl}/api/v0/block/put?cid-codec=raw&mhtype=sha2-256&pin=true` (Kubo RPC, multipart field `file`). Returns `Key`.
- `get`: `GET {gatewayUrl}/ipfs/{cid}`, 15 s timeout.
- The pinning provider must expose a Kubo-compatible RPC; a local `kubo` works too. If the team picks a provider without `block/put`, swap in a CAR upload there; the interface doesn't change.

### §8.9 Config (env)
| Var | Default | Notes |
|---|---|---|
| `SEPOLIA_RPC_URL` | — | Required if `SEPOLIA_ESCROW` is set |
| `SEPOLIA_ESCROW`, `SEPOLIA_START_BLOCK` | — | Chain enabled when set |
| `TACHI_RPC_URL` | `https://rpc-signet.tachibtc.com` | |
| `TACHI_ESCROW`, `TACHI_START_HEIGHT` | — | Chain enabled when set |
| `EVALUATOR_MAIN_KEY`, `EVALUATOR_BACKUP_KEY` | — | Required, different |
| `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`, `EVALUATOR_MODEL` | —, provider default | OpenRouter wins when both are set |
| `PINATA_JWT_SECRET` + `PINATA_GATEWAY_URL`, or `IPFS_API_URL` + `IPFS_GATEWAY_URL` | — | Pinata uploads are refused unless Pinata's CID equals the locally computed raw CID |
| `EVALUATOR_PORT`, `EVALUATOR_DB` | `8787`, `./evaluator.sqlite` | |
| `MARGIN_SEC_SEPOLIA`, `MARGIN_SEC_TACHI` | `60`, `180` | |
| `GIT_COMMIT` | `git rev-parse HEAD` at start | Goes into `reason.code` |

The seller tool (D) reads the evaluator URL from `packages/shared/src/config.ts` as `EVALUATOR_URL`.

---

## §9 Runbook (relative days; no fixed deadline)

**Day 0, after A's Sepolia addresses are final:**
1. `tsx services/governance/src/cli.ts mint`, which records the account address.
2. Deploy `SellerStake` with `governance_ = account`:
   ```
   forge script script/DeploySellerStake.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast
   ```
3. A deploys or redeploys `EvaluatorRegistry`, `SeedList` and `Feedback` with `governance_ = account`.
4. `cli configure`, then `cli status`. Every selector must show ready.
5. `cli freeze-request`, which records the txId.

**Day 1 (≥ 24 h later):**
1. `cli freeze-approve`.
2. The slash demo, §9.1.

**Any day: evaluator demo.** `pnpm --filter @nocap/evaluator start` with both chains configured. D's flow produces one passing and one failing job per chain.

### §9.1 Slash demo on Sepolia (PRD 6.7, 9.3, 10; TRD 9.5, 9.6)

Run from the repo root. `cli` = `pnpm exec tsx services/governance/src/cli.ts`. Keys and settings come from the root `.env`: `SEPOLIA_RPC_URL`, `DEMO_HUNTER_KEY`, `GOV_EVALUATOR_KEY`, `GOV_ADMIN_KEY`, `GOV_EXECUTOR_KEY`, `PINATA_JWT`, `PINATA_GATEWAY`. Every step appends its tx hash, explorer link and a `note` to `services/governance/deployments/sepolia.json`. SellerStake `0xD3d9689C91AE2f54008631371Eed5809C9541316`, MockUSDC `0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC` (open `mint`), bond 1 USDC, TTL 3 days, slash 5× fake, challenger 20%, account time-lock 1 day.

Fork rehearsal of the whole sequence, no Sepolia tx: `pnpm --filter @nocap/governance test -t "demo slash pipeline"`.

**Day S (stake and challenge):**
1. D stakes WeatherBot, from WeatherBot's own `ToolContext` (it needs $50 of MockUSDC first; the mint is open):
   ```ts
   import { stakeSeller } from '@nocap/agent-tools'
   await stakeSeller(ctx, { sellerStake: '0xD3d9689C91AE2f54008631371Eed5809C9541316', amount: parseUnits('50', 6) })
   ```
2. Fund the hunter with the 1 USDC bond (and Sepolia ETH for gas):
   `cast send 0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC "mint(address,uint256)" <hunter> 1000000 --rpc-url $SEPOLIA_RPC_URL --private-key $DEMO_HUNTER_KEY`
3. Get the published statement: the file B's `audit` wrote (`written …`), or `curl -o statement.json $PINATA_GATEWAY/ipfs/<cid>` with the CID from WeatherBot's ENS `audit-link`.
4. `cli challenge statement.json <linked buyer>`. It refuses a statement whose hash doesn't match, and any buyer that isn't `linked` with a path. It records `challenge` with `challengeId`, `fakeAmount` and `evidenceCid`.
5. `cli request-slash <challengeId>`. The amount defaults to 5 × fakeAmount, and the contract caps it at the stake. It refuses a challenge that expires before the time-lock ends, so run it within 2 days of step 4. It records `txId` and the request hash.
6. On camera, all three must be **mined and revert on chain** (each records `rejected:<kind>` with the decoded error):
   - `cli attempt early-approve <txId>` → `BeforeReleaseTime`. It refuses to send within 60 s of the release time, because then it would execute.
   - `cli attempt evaluator-approve <txId>` → `NoPermission(evaluator)`.
   - `cli attempt admin-request <challengeId> <amount>` → `NoPermission(admin)`.

   Each sends `gas=5000000` by default. If it reports "ran out of gas", that tx is not a rejection: re-run with a higher `gas=`.

**Day S+1 (≥ 24 h after step 5, before the challenge expires):**
7. On camera, `cli approve <txId> gas=20000000`. The explicit limit is for raised-gas Sepolia, where Bloxchain calls cost several times their local gas (the mint used ~76.7M on chain vs 16.2M locally); at ~0.0003 gwei it costs almost nothing. The inner `executeSlash` gets the 1M gas fixed at request time; it uses at most ~95k locally. Show the `SlashExecuted` event: slashed 5 × fake, 80% to `0x…dEaD`, 20% plus the 1 USDC bond to the hunter.

---

## §10 Cross-team asks (send these to A, B, D, E)
| To | Ask |
|---|---|
| A | §5: `jobs()` (done), indexed `jobId`, party check, demo windows (`MockUSDC.burn` dropped: slash sends to 0x…dEaD), `Governed` on SellerStake, SeedList and Feedback (all role C); EvaluatorRegistry uses `handOverGovernance`, `evm_version cancun` in `foundry.toml`, register the **Tachi-derived** evaluator addresses in Tachi's registry |
| B | Read `SlashExecuted` to correct real revenue. Use `ChainClient.getLogs` on Tachi |
| D | §3.1 vectors, §3.2, §3.3, §8.6 (retry on 409), `EVALUATOR_URL` |
| E | §3.3 shape in the `agent-context` record, `SlashExecuted` triggers subname prune |
| Team | IPFS provider with Kubo-compatible `block/put` (§8.8a) |

---

## §11 Test matrix
| Area | Test file | Cases |
|---|---|---|
| Crypto | `packages/shared/test/delivery.test.ts` | Vectors reproduce; round-trip; wrong chainId/escrow/jobId/key/nonce changes the hash; non-ASCII plaintext |
| specHash | `packages/shared/test/spec-hash.test.ts` | Matches an independent viem computation |
| reason | `packages/shared/test/reason.test.ts` | Canonical order; CID ↔ hash round-trip; `bafkrei` prefix |
| chain | `packages/shared/test/chain-sepolia.test.ts` (anvil), `chain-tachi.test.ts` (fake SDK) | Send/receipt/revert; serialization; gas cap; throttle; odd-Y address |
| ipfs | `packages/shared/test/ipfs.test.ts` | Request shape; CID returned; gateway timeout |
| Governed | `contracts/test/Governed.t.sol` | Only governance; zero address; event |
| SellerStake | `contracts/test/SellerStake.t.sol` | Every row of §6.2 plus its reverts; clamp to stake |
| Permission plan | `services/governance/test/permissions.test.ts` | §7.2 invariants |
| Governance fork | `services/governance/test/fork.test.ts` (needs `SEPOLIA_RPC_URL`) | §7.5 rows; allowed slash after warp; cancel; freeze; rotation; the §9.1 demo pipeline (stake → challenge → request → early, evaluator and admin attempts reverted on chain → warp → approve → burn + bounty) |
| Challenge | `services/governance/test/challenge.test.ts` | `linkEvidence`: linked path returned; unknown, missing buyer, empty path, malformed hop and edited statement refused |
| Evaluator core | `services/evaluator/test/core.test.ts` | Junk reveal discarded; schema fail; unsure/fail/pass; reason has no plaintext |
| Judge | `services/evaluator/test/judge.test.ts` | Parse; malformed → unsure; outage → throws |
| Schedule | `services/evaluator/test/schedule.test.ts` | Windows A/B; margins; already settled → done |
| Server | `services/evaluator/test/server.test.ts` | Every §8.6 status; unicode deliverable |
| Wiring | `services/evaluator/test/flow.test.ts` (fake chain and IPFS) | Valid → complete tx; none → reject at margin; no double send |
