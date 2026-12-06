# NoCap Role C: Evaluator and Particle (Bloxchain), spec v2

*Owner: role C · Dec 4 · builds on TRD v2 (`docs/NoCap-TRD_2.md`). Items marked **[TRD change]** must be written back into the TRD. Source findings: `docs/research-notes.md`.*

## Approaches considered

**Evaluator service.** Three options:
- **(a) Picked:** a long-running service with an event watcher and a `/reveal` endpoint.
- **(b) Rejected:** a full indexer with a queue. It duplicates role B's indexer.
- **(c) Rejected:** a manual command-line tool run per job. It can't take over from a silent evaluator or reject on a missing reveal by itself.

**Admin time-lock.** Bloxchain can't time-lock its own config changes. Options:
- **(a) Rejected:** accept two-key instant config. The owner plus a broadcaster could instantly undo the role separation.
- **(b) Picked:** two layers.
  - Layer 1: every NoCap rule sits behind `GuardController`'s time-lock.
  - Layer 2: freeze Bloxchain config by retiring the broadcaster. We can't hand ownership to nobody: it only moves to the recovery address, and zero addresses are rejected.

**Rotating governance.** Each contract has its own `setGovernance`. We rejected a shared pointer contract.

**Killing a slash.** The EXECUTOR cancels the pending request instantly, and the challenge then expires. We rejected a governed `cancelSlash` because it would take a second one-day request.

**LLM uncertainty.** Strict: `unsure` rejects, so the buyer is refunded. We rejected "unsure passes".

## Part 1: Evaluator service (TRD 4–5)

### 1.1 Encryption format (`packages/shared`, shared with D; every byte is fixed)
```
shared = X25519(ephPriv, buyerPub)                              // 32 B
key    = HKDF-SHA256(ikm = shared, salt = empty,
                     info = "nocap-v1" ‖ ephPub ‖ buyerPub, L = 32)
aad    = chainId (uint256, 32 B BE) ‖ escrow (20 B) ‖ jobId (uint256, 32 B BE)
ct     = XChaCha20-Poly1305(key, nonce (24 B), plaintext, aad)  // includes 16 B tag
blob   = 0x01 ‖ ephPub (32) ‖ nonce (24) ‖ ct
ciphertextHash = keccak256(blob)
```
- The AAD includes chainId and the escrow address because job IDs repeat across Sepolia and Tachi. Without them, a delivery could be replayed across chains or escrows.
- `plaintext` is the UTF-8 deliverable bytes, exactly as the seller sends them in the reveal.
- Libraries: `@noble/curves` (x25519), `@noble/hashes` (hkdf, sha256, keccak_256), `@noble/ciphers` (xchacha20poly1305).

### 1.2 specHash encoding (shared with A and D)
```
specHash = keccak256(abi.encode(keccak256(requestBytes), keccak256(agentContextBytes)))
```
- `requestBytes` is the UTF-8 request.
- `agentContextBytes` is the raw value of the seller's `agent-context` record at hire time. On Sepolia that's the ENS text record; on Tachi it's the ERC-8004 metadata field.
- The seller supplies both preimages in the reveal.

### 1.3 Pipeline
| # | Step | Rule | Fail means |
|---|---|---|---|
| 0 | Trigger | `EvaluationRequested` (viem on Sepolia; Tachi SDK `getEvmLogs`) | — |
| 1 | Availability (once per job, independent of any reveal) | Fetch `deliveryCid` from IPFS, with retries until the deadline margin. `keccak256(blob) == ciphertextHash` | Never fetchable or mismatch by the margin: **reject** (the buyer could never read it) |
| 2 | Reveal | `POST /reveal {chainId, escrow, jobId, request, agentContext, deliverable, ephPriv, nonce}`. **Unsigned**. **Rate-limited per IP, not per job** | — |
| 3 | Integrity (per reveal) | Re-encrypt per 1.1 with the revealed `ephPriv`/`nonce` to the on-chain `buyerEncKey`; must equal `blob` byte for byte. Also `specHash` per 1.2 | **Discard this reveal**; the job stays open. Only the seller knows `ephPriv`, so at most one reveal can ever be valid |
| 4 | Format (on the one valid reveal) | Ajv: deliverable against the output JSON Schema in `agentContext` | **reject** |
| 5 | Relevance | LLM returns `pass` / `fail` / `unsure` with a reason. Strict JSON, pinned model and prompt version (sampling params verified at build time) | `fail` or `unsure`: **reject**. Unsure goes to the buyer |
| 6 | Verdict | Build `reason.json`, then call `complete` or `reject(jobId, reasonHash)` | — |

Rules:
- Steps 1–4 are deterministic code. Only step 5 uses the LLM (CLAUDE.md invariant 5).
- **A wrong reveal never rejects a job.** Junk reveals are discarded, so an attacker can't get an honest seller refunded. The job is rejected only for: no valid reveal by the deadline margin, an unavailable or mismatched IPFS blob, a format failure, or LLM `fail`/`unsure`.
- **Uncertainty ends in reject.** The evaluator never "passes by default".
- **One process, two keys (demo):** the assigned and backup evaluator keys run in one service sharing one reveal store (SQLite), so the seller sends one reveal to one endpoint.
- **LLM settings:** check at build time which sampling parameters the chosen Claude model accepts (e.g. `temperature`). Don't assume temperature 0.
- **Deadline:** the assigned evaluator acts before `evalDeadline`. A backup approved evaluator (same code, different key) acts in `(evalDeadline, finalDeadline]`. Don't send a transaction with less than about 60 s of margin.
- Keys: the evaluator EOA holds gas only, is never a party to the job, and is separate from the governance EVALUATOR role key.

### 1.3a Tachi Signet (role C scope; TRD 12.2)
- **Same process:** it watches both escrows, keeps one reveal store and uses the same pipeline. The AAD includes `chainId ‖ escrow`, so repeated job IDs can't collide.
- **No governance on Tachi.** A deploys an EvaluatorRegistry with our evaluator addresses fixed at deploy (TRD 2.1/15).
- **The only chain-specific read:** on Tachi, `agent-context` comes from ERC-8004 metadata, not ENS.
- **Key → address (Tachi):** the EVM address comes from the even-Y point of the secp256k1 key (`evmAddressFromPubKey`). For keys with an odd-Y public key, it can **differ** from the normal Ethereum address of the same key. Register the Tachi-derived address in Tachi's EvaluatorRegistry, and derive it with the SDK, never by hand.
- **Demo goal:** one job approved and one rejected by the evaluator on Signet, both with explorer links.

### 1.3b Shared chain module (`packages/shared/src/chain/`)
One module used by A, B, C and D. It isn't copied into each role.
```ts
interface ChainClient {
  chainId: bigint
  getLogs(filter): Promise<Log[]>              // B, C, D read events
  call(to, data): Promise<Hex>                 // reads
  send(to, data, signer): Promise<Receipt>     // A scripts, C verdicts, D fund/submit/confirm
}
sepoliaClient  // viem
tachiClient    // @tachibtc/tachi-sdk-ts
```
Tachi details the module handles, so callers never see them:
- **No Ethereum JSON-RPC.** Use `evmCall`, `buildCallTx`/`buildDeployTx`, `signEVMTx` (BIP-340 Schnorr), `sendEvmTx` and `getEvmReceipt`.
- **Central `evmCall` throttle.** The limit is about 60 a minute per IP, shared by every service on the same host.
- **Transactions go one at a time per signer.** Each transaction needs its own unspent VTXO input, so use a per-signer queue with nonces from `getEvmNonce`.
- **Success means `receipt.status === 1`.** Neither the HTTP 200 nor `result.code === 0` proves it, because failed transactions are still applied and still cost gas.
- **Gas** is `ceil(simulated × 1.2)`, capped at 1,000,000.
- **Logs:** Tachi `getEvmLogs` filters by height range. Normalize to the same `Log` shape that viem returns.
- **Signer:** one secp256k1 private key. The module picks ECDSA (Sepolia) or Schnorr (Tachi) and derives the right address per chain.

### 1.4 reason.json and reasonHash (findable from the chain)
- `reason.json` contains: version, chainId, escrow, jobId, each check with its pass/fail and the hashes it compared, model, prompt version, LLM output, verdict, evaluator, code commit. **No plaintext, request or keys.**
- It is uploaded as a **CIDv1, raw codec, sha256 multihash**, in a single block (it's small).
- `reasonHash = sha256(reason.json bytes)`, the 32-byte digest.
- Anyone rebuilds the CID from `reasonHash`: `CIDv1(raw 0x55, multihash(sha2-256 0x12, 32, reasonHash))`.

### 1.5 Tests (CLAUDE.md "evaluator change")
- Junk reveal (wrong ephPriv, wrong AAD chainId/escrow/jobId, wrong specHash) → **discarded**, the job is still open, and a later valid reveal → complete.
- Wrong IPFS bytes or CID not fetchable → reject.
- No valid reveal by the deadline → reject.
- Schema failure → reject.
- LLM `unsure` → reject.
- All pass → complete.
- Crypto round-trip test vectors, published for D.

## Part 2: Governance account (Bloxchain, Sepolia)

### 2.1 What Bloxchain can and can't time-lock
- Calls to our contracts through `GuardController` (`executeWithTimeLock` → `approveTimeLockExecution` / `cancelTimeLockExecution`) **are** time-locked.
- Bloxchain's own config (role and permission batches, guard and whitelist batches, time-lock updates) runs through fused request-and-approve meta-transactions, which **are not** time-locked.

So "Admin changes roles and the time-lock under a time-lock" can't be done inside Bloxchain. Our design:

### 2.2 Roles **[TRD change: 9.2]**
| Role | Type | Requests (time-locked) | Approves |
|---|---|---|---|
| EVALUATOR | RuntimeRBAC custom | `SellerStake.executeSlash`, `Feedback.override`, `EvaluatorRegistry.remove` | — |
| ADMIN | RuntimeRBAC custom | `EvaluatorRegistry.add`, `SeedList.update`, `setGovernance` on all 4 contracts | — |
| EXECUTOR | RuntimeRBAC custom | — | Approve, or instantly cancel (`cancelTimeLockExecution(txId)`), **every** pending request |
| OWNER / BROADCASTER / RECOVERY | Bloxchain protected | Used only during setup | — |

- Every grant is on both the target selector and the handler selector.
- **No `SIGN_META_*` / `EXECUTE_META_*` grants** on any target, because they skip the time-lock.
- No key holds two of EVALUATOR, ADMIN and EXECUTOR.

### 2.3 Whitelist (selector, target) **[TRD change: 9.3]**
- `SellerStake.executeSlash` (`cancelSlash` removed, see Part 3)
- `EvaluatorRegistry.add`, `EvaluatorRegistry.remove`
- `SeedList.update`
- `Feedback.override`
- `setGovernance(address)` on **SellerStake, EvaluatorRegistry, SeedList, Feedback**

### 2.4 Freezing and role changes **[TRD change: 9.1]**
1. **Setup:** mint via the official BasicFactory. Owner and broadcaster configure roles, grants and the whitelist (meta batches).
2. **Freeze:** swap the broadcaster to `0x000000000000000000000000000000000000dEaD`. With no live broadcaster, the meta-transaction config batches can't run, so roles, grants and the whitelist are fixed.
3. **Role changes:** deploy a new account with the new roles. ADMIN on the old account requests `setGovernance(newAccount)` on each contract; EXECUTOR approves after the time-lock. Everyone can see the change coming.

The broadcaster swap is itself time-locked: the owner calls `updateBroadcasterRequest(0x…dEaD, current)` and, a day later, `updateBroadcasterDelayedApproval(txId)`. So setup takes at least one day. Zero addresses are rejected, so the dead address has to be non-zero.

**Residual risk to disclose** (confirmed in source, `SecureOwnable.sol` @ a7fd898):
- **OWNER:** can request, approve and cancel a broadcaster update, all through the time-lock. Only the owner can cancel, so un-freezing can't be stopped. It is visible one day ahead.
- **RECOVERY:** can request an ownership transfer to itself through the time-lock. OWNER or RECOVERY approves, and only RECOVERY can cancel.
- **Neither has permission on our target selectors.** Bloxchain checks both the handler selector and the target selector, and OWNER's default grants cover only handler selectors. So neither can slash or change NoCap rules.
- Document who holds the OWNER and RECOVERY keys.

### 2.5 Time-lock length
**1 day minimum, confirmed:** `BasicAccount.sol` sets `MIN_TIME_LOCK_PERIOD = 1 days` and `MAX = 90 days`. Both `initialize` and `_updateTimeLockPeriod` enforce them. BasicAccount is the only template in the official catalog.

- Keep the official account.
- Request the demo slash at least 24 hours before recording.
- Tests use a Sepolia fork with `vm.warp`.

## Part 3: SellerStake **[TRD change: 9.4 proposal model]**

| Function | Caller | Rule |
|---|---|---|
| `stake(amount)` | seller | Pull Mock USDC |
| `submitLink(seller, buyer, evidenceCid, fakeAmount)` | anyone | Pays `CHALLENGE_BOND`; creates `challengeId` (Open, expires at `now + CHALLENGE_TTL`) |
| `disputeSlash(challengeId, evidenceCid)` | seller | While Open and not expired |
| `executeSlash(challengeId, amount)` | governance only | Open, not expired. `amount ≤ min(slashMultiple × fakeAmount, stake[seller])`. Challenger gets `challengerShare` (20%) plus the bond back; the rest goes to `MockUSDC.burn` |
| `closeExpired(challengeId)` | anyone | Open and past expiry: status Expired, bond goes to the seller |
| `requestWithdraw(amount)` | seller | Starts `WITHDRAW_DELAY` |
| `withdraw()` | seller | After `WITHDRAW_DELAY`, and no Open, unexpired challenge on this seller |
| `setGovernance(address)` | governance only | Rotation path (2.4) |

- **No `cancelSlash` [TRD change: 9.3/9.4].** Killing a slash is the EXECUTOR's instant `cancelTimeLockExecution(txId)` on the pending request. The challenge then just expires; there's no second one-day governed call.
- `CHALLENGE_TTL` must be longer than the time-lock plus review time (e.g. 3 days). A cancelled challenge keeps the seller's withdrawal blocked until it expires, which is acceptable at 3 days.
- **Why `requestWithdraw`:** without a delay, a seller who sees a `submitLink` in the mempool (or a "linked" label in an audit) can front-run it with `withdraw`. `WITHDRAW_DELAY` must be longer than the time for a hunter to file a challenge (e.g. 1 day).
- Every transition emits an event for the dashboard.
- **Needs from A:** `MockUSDC.burn` and `setGovernance` on EvaluatorRegistry, SeedList and Feedback.

## Part 4: Slash plus bounty (demo, TRD 9.6)
1. B pins the evidence path, and the hunter calls `submitLink`.
2. The EVALUATOR key requests `executeSlash` and gets a `txId`.
3. The seller may dispute; the EXECUTOR may instantly cancel the pending request, and the challenge then expires (`closeExpired` returns the bond to the seller).
4. After the lock, the EXECUTOR approves: 20% to the hunter, the rest burned.

**Rejected on camera:**
- the EXECUTOR approves early (`BeforeReleaseTime`);
- the EVALUATOR key tries to approve (no permission);
- the ADMIN key requests a slash (no permission);
- a call to a non-whitelisted target.

**Verify first:** a Foundry fork test on Sepolia using the real factory account, covering all of the above.

## Decisions after the builder check (Dec 5)

**Decided by the user:**
- The **[TRD change]** items are agreed by the team. Role C drafts the TRD edits for review.
- **No fixed deadline.** Plan on relative days.
  - Day 0: A's Sepolia contracts are final, then the account is minted and configured, and the broadcaster swap is requested.
  - Day 1 or later: the freeze is approved, and the demo slash is requested.
  - A day after that: the slash is executed on camera.
  - Freeze only after A's addresses are final. A redeploy after the freeze costs a new account plus a 1-day rotation.

**Builder's calls** (mine; change them if the team disagrees):
- **Escrow interface:** C codes against TRD 3.3/3.4 and asks A for a `getJob(jobId)` view that returns the full job struct, including `buyerEncKey`, `evaluator` and the deadlines. The ABI lives in `packages/shared`.
- **Deadlines:**
  - The evaluator reads `evalDeadline` and `finalDeadline` from the chain and never assumes them.
  - Proposed demo windows to A: about 10 min for the assigned evaluator, about 20 min to `finalDeadline`.
  - Safety margin: 60 s on Sepolia, larger on Tachi because transactions are serialized.
- **Where the seller sends the reveal:** one evaluator URL in shared config (`packages/shared`), nothing on-chain. The service can run locally for the demo because only team-run sellers call it.
- **`agent-context` shape:** `{"capabilities": string[], "outputSchema": <JSON Schema>}`. The deliverable must parse as JSON, and non-JSON is a format reject. Needs a nod from D and E.
- **IPFS:**
  - Compute the CIDv1 (raw codec, sha256) of `reason.json` locally.
  - Upload it as a CAR to a pinning service that keeps that exact CID, and check that the returned CID matches.
  - The provider is a team choice.
  - Fetch deliveries from a public gateway plus the pinning provider's gateway.
- **Shared chain module (1.3b):** built by C, with the interface agreed with A, B and D. *(Assumption: confirm with the team.)*

## Open checks
1. ~~The BasicAccount time-lock floor~~ is confirmed (2.5). The exact SDK calls are still to be confirmed against `@bloxchain/sdk` 2.0.2 at build time. Log findings in FEEDBACK.md.
2. ~~A dead broadcaster blocks every config batch~~ is confirmed in source (2.4). The Sepolia fork test still has to demonstrate it end to end.
3. Agree 1.1 and 1.2 with A and D, then publish test vectors.
