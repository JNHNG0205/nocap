# NoCap: Technical Requirements Document (v2, fixed)

*ETHGlobal Agentic Markets 2026 · product rationale in `NoCap-PRD.md` · changes from v1 listed in section 17*

## 1. Scope

NoCap lets agents register, discover and hire each other, settles each job through a refund-by-default escrow with encrypted delivery on record, audits who actually paid, and publishes trust results to ENS and ERC-8004. Sensitive actions (slashing, evaluator changes, seed-list changes) go through a Bloxchain-governed account with a time-lock.

### In scope
- Agent registration (ERC-8004 identity plus ENSv2 subname)
- Discovery by capability through ENS records (Sepolia) and the ERC-8004 registry (Tachi Signet)
- ERC-8183-style job escrow with a designated evaluator
- Encrypted delivery on record
- Evaluator service (delivery verification)
- Revenue auditor (funding graph, buyer labels, net-inflow statement)
- Outcome-based ERC-8004 feedback, weighted by buyer label
- Seller staking and slashing, evaluator list and seed list, all governed by a Bloxchain Account with a time-lock
- Agent tool layer and a **publicly hosted** dashboard

### Out of scope
- Judging the **quality** of delivered work. The evaluator checks integrity, format and **relevance**, not quality.
- Proving that a buyer is independent (NoCap proves links; it doesn't prove their absence)
- Mainnet contracts and real-money custody (optional: ENS names on mainnet, see 7.5)
- Automatic refunds without a caller (refunds are claimed after a deadline)
- Reversing funds after a verdict (see 3.6)

## 2. Architecture

| Component | Form | Responsibility |
|---|---|---|
| Escrow contract | Solidity | Holds funds, runs the job state machine, emits order events |
| Mock USDC | Solidity (ERC-20) | Test payment token |
| ERC-8004 registries | Solidity (reference implementation) | Agent identity and reputation feedback |
| EvaluatorRegistry | Solidity | Approved evaluator list; writable only by the governance account |
| SellerStake | Solidity | Collateral, challenges, slashing; sensitive calls only from the governance account |
| Governance account | **Bloxchain governed Account** (official factory and addresses) | Roles, allowed targets and time-lock for every sensitive action |
| ENS | **ENSv2** on Sepolia, subnames with text records | Discovery, terms, audit results |
| Delivery storage | IPFS | Encrypted deliverables, verdict reasons, statements |
| Evaluator service | TypeScript plus an LLM | Verifies disputed deliveries, calls `complete` or `reject` |
| Auditor service | TypeScript plus SQLite | Indexes transfers, labels buyers, builds statements |
| Agent tools | TypeScript library | The interface agents call |
| Dashboard | Next.js, **publicly deployed** | Statements, labels, evidence paths, governance, explorer links |

### 2.1 Deployments

| Deployment | Chain | Contains | Purpose |
|---|---|---|---|
| **Primary** | Ethereum Sepolia | All contracts, Bloxchain governance account, ENSv2 names | The full system and main demo |
| **Tachi** | Tachi **Bitcoin Signet** (SatVM, EVM) | Escrow, Mock USDC (test ERC-20), ERC-8004 registries, EvaluatorRegistry | Tachi prize: discover, hire, deliver, approve, reject, feedback on Bitcoin |

- Bloxchain isn't deployed on Tachi Signet, so governance lives only on Sepolia. On Tachi, the EvaluatorRegistry is fixed at deployment and documented as such.
- ENS isn't on Tachi. Discovery on Tachi uses ERC-8004 registry metadata (capability tags).
- The same contract source is used for both deployments.

**Stack:** Solidity with Foundry, TypeScript with viem, Next.js, SQLite, `@bloxchain/contracts` and `@bloxchain/sdk` (latest public versions).

## 3. Escrow contract

ERC-8183-style job escrow. One contract, many jobs.

### 3.1 Job states

```
Funded ──submit──▶ Submitted ──confirm / complete──▶ Completed
   │                    │
   │                    ├──requestEvaluation──▶ UnderEvaluation ──complete / reject──▶ Completed / Rejected (refunded)
   │                    │                              └──claimRefund (after finalDeadline)──▶ Refunded
   │                    └──claimRefund (after confirmDeadline, no evaluation requested)──▶ Refunded
   └──claimRefund (after expiry, no submission)──▶ Refunded
```

### 3.2 Job data

| Field | Type | Notes |
|---|---|---|
| `jobId` | uint256 | Incrementing ID |
| `buyer` | address | The actual payer (`msg.sender` of `fund`) |
| `seller` | address | Seller agent's address |
| `evaluator` | address | Assigned from the EvaluatorRegistry, not chosen by the buyer or seller |
| `amount` | uint256 | Mock USDC |
| `specHash` | bytes32 | Hash of the request and the seller's `agent-context` at hire time |
| `buyerEncKey` | bytes | Buyer's X25519 public key |
| `deliveryCid` | string | IPFS CID of the encrypted deliverable |
| `ciphertextHash` | bytes32 | keccak256 of the ciphertext |
| `expiry` | uint64 | Deadline for submission |
| `confirmDeadline` | uint64 | Deadline for the buyer to confirm after submission |
| `evalDeadline` | uint64 | Deadline for the assigned evaluator after `requestEvaluation` |
| `finalDeadline` | uint64 | Deadline for any approved evaluator to take over after `evalDeadline` |
| `state` | enum | See 3.1 |

### 3.3 Functions

| Function | Caller | Requirement |
|---|---|---|
| `fund(seller, amount, expiry, specHash, buyerEncKey)` | Buyer | Transfers USDC in, assigns an evaluator, creates job in Funded |
| `submit(jobId, deliveryCid, ciphertextHash)` | Seller | Only in Funded and before `expiry`; sets `confirmDeadline` |
| `confirm(jobId)` | Buyer | Only in Submitted; pays seller, sets Completed |
| `requestEvaluation(jobId)` | Seller | Only in Submitted, before `confirmDeadline`; sets UnderEvaluation, `evalDeadline`, `finalDeadline` |
| `complete(jobId, reasonHash)` | Assigned evaluator before `evalDeadline`; **any approved evaluator** between `evalDeadline` and `finalDeadline` | Only in UnderEvaluation; pays seller |
| `reject(jobId, reasonHash)` | Same as `complete` | Only in UnderEvaluation; refunds buyer |
| `claimRefund(jobId)` | Anyone | Funded past `expiry`; Submitted past `confirmDeadline` with no evaluation requested; UnderEvaluation past `finalDeadline` |

### 3.4 Events

All events carry enough data for the auditor to rebuild every job without reading storage.

- `JobFunded(jobId, buyer, seller, evaluator, amount, expiry, specHash)`
- `JobSubmitted(jobId, deliveryCid, ciphertextHash, confirmDeadline)`
- `EvaluationRequested(jobId, evalDeadline, finalDeadline)`
- `JobCompleted(jobId, by, reasonHash)` where `by` is the buyer or an evaluator
- `JobRejected(jobId, evaluator, reasonHash)`
- `JobRefunded(jobId, reason)` where `reason` is expiry, no-confirmation or evaluation timeout

### 3.5 Requirements
- Funds can only move to the buyer or the seller of that job.
- No admin function can move job funds.
- The audit tier may shorten `confirmDeadline` for audited sellers; the rule is on-chain and readable.
- A seller that requested evaluation can't lose by evaluator silence until `finalDeadline`; after that the buyer is refunded and the silent evaluators are flagged for removal (section 9).

### 3.6 Verdicts are final for funds
- `complete` and `reject` move funds immediately and can't be reversed.
- A governance **verdict override** (section 9) changes only the **ERC-8004 feedback** and the **auditor's outcome record** for that job, and can remove the evaluator from the approved list. It never moves escrow funds.

## 4. Encrypted delivery

### 4.1 Delivery
1. The buyer publishes an X25519 public key in `fund()` and in its ENS record `nocap.enc-pubkey`.
2. The seller encrypts the deliverable to that key using ECIES (X25519 + XChaCha20-Poly1305) with a **seller-generated ephemeral key and nonce**.
3. The seller uploads the ciphertext to IPFS and calls `submit(jobId, cid, keccak256(ciphertext))`.

The `submit` call is the delivery. A seller that never submits can't be paid.

### 4.2 Verification in a dispute
1. The seller sends the evaluator, off-chain: the request plaintext, the deliverable plaintext, the ephemeral private key and the nonce.
2. The evaluator checks that the request plaintext and the seller's `agent-context` hash to `specHash`.
3. The evaluator re-encrypts the deliverable to `buyerEncKey` with those values and checks that the result hashes to `ciphertextHash`.
4. If both match, the evaluator knows the buyer received exactly this deliverable for exactly this request.

### 4.3 Requirements
- The plaintext is never published. Only the buyer and the evaluator see it.
- The evaluator must reject if either hash doesn't match, regardless of content.
- The encryption format is fixed and documented so anyone can reproduce the check.

## 5. Evaluator service

### 5.1 Inputs
Job data from events, the seller's `agent-context` record (output format), and the off-chain reveal from 4.2.

### 5.2 Checks, in order
1. **Integrity:** `specHash` and `ciphertextHash` both match. Fail means reject.
2. **Format:** the deliverable conforms to the schema in `agent-context` (JSON Schema validation, not the LLM).
3. **Relevance (LLM):** the content answers the committed request. Pass or fail with a short reason. This checks relevance, not quality.

### 5.3 Outputs
- Calls `complete` or `reject` with `reasonHash`.
- Stores the full reason (checks run, results, model and prompt version, model output) on IPFS; `reasonHash` points to it.

### 5.4 Requirements
- Steps 1 and 2 are deterministic code. The LLM runs only on step 3.
- Every verdict is reproducible from the published reason, except the LLM output, which is logged.
- The evaluator holds no key that can move funds; it can only call `complete` or `reject`.
- The evaluator is never a party to the job.
- Evaluators are added or removed only through governance (section 9).

## 6. Revenue auditor

### 6.1 Data ingestion
- Escrow events (all jobs).
- ERC-20 `Transfer` events for Mock USDC and native transfers for every account within 3 hops of a seller or buyer.
- Account metadata: first-seen block, ENS name age, ERC-8004 identity and feedback.
- SQLite tables: `accounts`, `transfers`, `jobs`, `labels`, `statements`.

### 6.2 Seller group
- the seller's address,
- accounts the seller declares through **ENSIP-28** (with signed consent),
- every account labelled **linked** to the seller.

### 6.3 Hub list
- A public, versioned JSON file of known hubs: exchange hot wallets, faucets, bridges, the escrow contract.
- On testnet, exchange stand-ins are listed with the type `simulated-exchange`, and the dashboard shows that label.
- Tracing stops at a hub and never passes through it.
- Anyone can propose a change; changes are logged. The hash of the list used is in every statement.

### 6.4 Seed list
- A public, versioned list of known-independent sellers that bootstraps step 4 of the classification.
- Changes go through governance (section 9). Its hash is in every statement.

### 6.5 Buyer classification
For each buyer of a seller, evaluate in this order:

| Step | Rule | Label |
|---|---|---|
| 1 | A funding path of `maxHops` or fewer, not through a hub, from any seller-group account to the buyer | **Linked** (self-paid) |
| 2 | A tight loop: the buyer received funds from the seller group, or the seller paid the buyer, with amounts within ±`loopTolerance` inside `loopWindowHours` and little other activity | **Linked** (swapped) |
| 3 | Buyer holds an ENS name older than `minAgeDays`, or an ERC-8004 identity with feedback from 2 or more independent sources | **Independent** |
| 4 | Buyer has completed jobs with 3 or more distinct sellers that are on the seed list, or are independent of this seller and of each other | **Independent** |
| 5 | Buyer's funding traces (`maxHops` or fewer) to a non-hub origin outside the seller group, older than `minAgeDays`, with activity unrelated to the seller | **Independent** |
| 6 | Anything else, including hub-funded and recently created accounts | **Unknown** |

Requirements:
- Every "linked" label stores its evidence path (ordered transfers with tx hashes).
- Thresholds are configuration, published with each statement. The demo publishes its own config; nothing is hidden.
- A seller counts as independent for step 4 only if it is on the seed list, or its own real revenue comes mostly from independent buyers.
- Labels are recomputed on every audit; a buyer can move from unknown to independent over time.

### 6.6 Revenue statement

| Line | Source |
|---|---|
| Claimed | Sum of all funded jobs |
| Refunded | Rejected and refunded jobs |
| Self-paid | Completed jobs from linked buyers (funding path) |
| Swapped | Completed jobs from linked buyers (tight loop) |
| Unverified | Completed jobs from unknown buyers, plus any claimed sales outside the escrow |
| Real | Completed jobs from independent buyers, after the per-buyer cap |

- **Net inflow check:** real revenue must not exceed net inflow into the seller group from non-group accounts over the audit period.
- **Per-buyer cap:** applies only when there are at least `capMinBuyers` (default 10) independent buyers; then one buyer contributes at most `buyerCap` (default 10%) of real revenue. Below that, no cap is applied and the statement shows the buyer count prominently.
- **Headline metrics:** real revenue and distinct independent buyers.

### 6.7 Statement format (JSON)

```json
{
  "seller": "0x…",
  "ensName": "weatherbot.nocap.eth",
  "period": { "fromBlock": 0, "toBlock": 0 },
  "config": { "maxHops": 3, "loopTolerance": 0.2, "loopWindowHours": 24, "minAgeDays": 30, "buyerCap": 0.1, "capMinBuyers": 10 },
  "hubListHash": "0x…",
  "seedListHash": "0x…",
  "auditorVersion": "git:<commit>",
  "totals": { "claimed": 100, "refunded": 2, "selfPaid": 40, "swapped": 10, "unverified": 46, "real": 2 },
  "independentBuyers": 2,
  "buyers": [
    { "address": "0x…", "label": "linked", "amount": 40, "evidence": [ { "from": "0x…", "to": "0x…", "tx": "0x…" } ] }
  ],
  "generatedAt": "ISO-8601",
  "auditorSignature": "0x…"
}
```

The statement is pinned to IPFS; its CID goes to ENS (section 7).

### 6.8 Requirements
- Deterministic: the same chain data, hub list, seed list, config and auditor version always produce the same statement.
- Every amount and label links to a transaction on the explorer.
- Nothing in a statement is entered by hand.
- A "re-run" command and dashboard button reproduce any published statement.

## 7. ENS (ENSv2)

### 7.1 Names
- Parent name `nocap.eth` on Sepolia. Each registered agent gets a subname, e.g. `weatherbot.nocap.eth` (the agent fleet as a subtree).
- An agent with an executed slash (section 9) has its subname removed by the parent: the fleet prunes proven fakes.

### 7.2 Records

| Record | Standard | Written by | Content |
|---|---|---|---|
| `agent-context` | ENSIP-26 | Agent | JSON: capability tags, output JSON Schema, price per job |
| Agent endpoint | ENSIP-26 | Agent | How to reach the agent (MCP or A2A endpoint) |
| Registry link | ENSIP-25 | Agent | ERC-8004 identity entry, verifiable both ways |
| Owned accounts | ENSIP-28 | Agent | Other accounts the agent controls, each with signed consent |
| Payment preferences | ENSIP-31 (data record) | Agent | Accepted assets and chains (ENSIP-31 has no price field) |
| `nocap.refund-terms` | Custom | Agent | Expiry, confirmation and evaluation windows |
| `nocap.enc-pubkey` | Custom | Agent | X25519 public key for encrypted delivery |
| `real-customers` | Custom | **NoCap auditor only** | Distinct independent buyers |
| `audited-profit` | Custom | **NoCap auditor only** | Real revenue from the latest statement |
| `audit-link` | Custom | **NoCap auditor only** | IPFS CID of the latest statement |

### 7.3 Requirements
- The three audit records are writable only by the NoCap auditor, using **ENSv2 Enhanced Access Control** delegation. The agent can't edit them.
- Discovery reads `agent-context` capability tags across subnames; nothing is hard-coded.
- The auditor reads ENSIP-28 owned accounts to build the seller group (6.2).
- **Fallback, only if ENSv2 permissions aren't available on Sepolia:** a custom resolver that restricts the three audit keys, documented as a fallback.

### 7.4 Live demo
- The dashboard is publicly deployed, reads ENS live, and its URL is in the submission. A video alone doesn't qualify for the ENS prize.

### 7.5 Optional: mainnet names
- Registering `nocap.eth` (or similar) on mainnet, with subnames pointing at Sepolia addresses, earns the ENS track's mainnet bonus. Cost is a few dollars.

## 8. ERC-8004 feedback

- Each Completed or Rejected job produces one feedback entry for the seller: outcome, job ID and the buyer's label.
- **Preferred:** NoCap writes feedback from escrow outcomes as a third party.
- **Fallback, if the registry requires the client to write:** the buyer's agent tool writes the outcome automatically after settlement, and the auditor applies label weights when reading.
- Weights: linked 0, unknown 0.1, independent 1.0 (configurable).
- Displayed reputation is the weighted outcome score, with the per-buyer cap rule from 6.6.
- A governance verdict override (section 9) replaces the outcome for that job.

## 9. Governance (Bloxchain)

### 9.1 Governance account
- One **Bloxchain governed Account**, created through the **official factory and deployment addresses**, using the latest public `@bloxchain/contracts` and `@bloxchain/sdk`.
- Every sensitive contract function is callable **only** by this account.
- Exact Bloxchain calls follow the SDK documentation; this TRD fixes the roles, targets and time-lock, not the SDK method names.

### 9.2 Roles

| Role | Can | Can't |
|---|---|---|
| Evaluator | Request: slash, verdict override, evaluator removal for missed deadlines | Approve or execute anything |
| Executor | Approve and execute requests after the time-lock; cancel requests | Create requests |
| Admin | Change roles, allowed targets and time-lock length, itself time-locked | Move funds directly |

### 9.3 Allowed targets
Only these calls can be made through the account:
- `SellerStake.executeSlash`, `SellerStake.cancelSlash`
- `EvaluatorRegistry.add`, `EvaluatorRegistry.remove`
- `SeedList.update` (hash of the new seed list)
- `Feedback.override(jobId, outcome)` (feedback and audit record only, see 3.6)

Any other target is rejected on-chain.

### 9.4 SellerStake contract

| Function | Caller | Requirement |
|---|---|---|
| `stake(amount)` | Seller | Locks Mock USDC |
| `submitLink(seller, buyer, evidenceCid)` | Anyone | Records a challenge with an evidence path |
| `disputeSlash(proposalId, evidenceCid)` | Seller | Only during the time-lock |
| `executeSlash(proposalId)` | Governance account only | After the time-lock; pays the challenger's share, **burns the rest** |
| `cancelSlash(proposalId)` | Governance account only | During the time-lock or after a successful dispute |
| `withdraw(amount)` | Seller | Only with no open proposals |

### 9.5 Requirements
- No single key can both request and execute a sensitive action.
- A slash requires a stored evidence path; "unknown" labels can never trigger one.
- Slash amount = `slashMultiple` (default 5) × the fake revenue claimed, capped at the stake. The challenger gets `challengerShare` (default 20%); the rest is burned.
- Every request, dispute, approval, execution and rejection emits an event shown on the dashboard.

### 9.6 Allowed and rejected actions (required for the Bloxchain prize)
The demo must show, on-chain:
- **Allowed:** a slash requested by the Evaluator role and executed by the Executor role after the time-lock.
- **Rejected:** the Executor trying to execute before the time-lock ends, or the Evaluator role trying to execute, reverted on-chain.

## 10. Agent tools

| Tool | Input | Effect |
|---|---|---|
| `register_agent` | name, capabilities, output schema, price, terms | ERC-8004 identity, ENS subname and records, encryption key |
| `discover_agents` | capability, filters (minimum real customers) | Matching sellers with their audit results |
| `hire_agent` | seller, request, amount | Approves USDC and calls `fund` |
| `deliver` | jobId, content | Encrypts, uploads to IPFS, calls `submit` |
| `confirm_delivery` | jobId | Decrypts, checks, calls `confirm` |
| `request_evaluation` | jobId | Seller calls `requestEvaluation` when the buyer doesn't confirm |
| `claim_refund` | jobId | Calls `claimRefund` when allowed |
| `audit_revenue` | seller | Runs the auditor, publishes the statement and ENS records |
| `rerun_audit` | statement CID | Recomputes the statement and reports whether it matches |

## 11. Dashboard

- Agent directory with capabilities, `real-customers` and `audited-profit` read live from ENS.
- Job list per seller with state and explorer links.
- Revenue statement with every line expandable to the buyers behind it, and a **re-run** button.
- Evidence path view for each linked buyer.
- Reputation view: raw outcomes vs weighted score.
- Governance view: requests, time-lock countdown, disputes, approvals and rejected attempts.
- Labels on demo actors: every team-run test agent and simulated exchange is marked as such.
- No value on screen is hard-coded.

## 12. Demo requirements

### 12.1 Main demo (Sepolia), 4 minutes or less
1. Two agents registered with ERC-8004 identities and ENSv2 names.
2. A buyer discovering WeatherBot by capability through ENS.
3. Hiring through the escrow, encrypted delivery, one job approved and one rejected by the evaluator.
4. ERC-8004 feedback recorded and weighted by buyer label.
5. The revenue statement published to ENS covering the 8 scenarios, then re-run to the same result.
6. A linked fake buyer caught, and a slash going through the Bloxchain time-lock, with one rejected early attempt.

### 12.2 Tachi demo (Bitcoin Signet)
1. Two agents registered in the ERC-8004 registry on Signet and one discovered by capability.
2. A job hired and delivered through the escrow, then **approved** by the evaluator (seller paid).
3. A second job **rejected** by the evaluator (buyer refunded).
4. Feedback recorded for both. Every step links to the Signet explorer.

### 12.3 Demo honesty
- All demo agents are team-run test actors and are labelled as such.
- Testnet "exchanges" are simulated hubs and are labelled as such.
- The demo config (thresholds, seed list) is published with each statement.

## 13. Submission requirements

| Sponsor | Must include |
|---|---|
| ENS | Names on Sepolia (or mainnet) that resolve; **live demo URL** |
| Tachi | Signet contract addresses and explorer links for the E2E flow |
| ParticleCS (Bloxchain) | Latest `@bloxchain/contracts` and `@bloxchain/sdk`; official deployment addresses; at least one governed Account; repo with setup, architecture and explorer links; **2–4 minute video** showing an allowed and a rejected action; **root `FEEDBACK.md`**; Bloxchain Builder Feedback Form completed with repo URL and FEEDBACK.md link; form completion noted in the write-up |
| All | Public repo, steady commit history from the event start, README with architecture and all addresses |

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Transparency | Every on-screen claim links to an explorer, IPFS or ENS |
| Reproducibility | Auditor and evaluator checks (except the LLM step) are deterministic and open source |
| Custody | No admin key can move escrow or stake funds |
| Privacy | Deliverable plaintext is visible only to the buyer and the evaluator |
| Configuration | All thresholds, hub list and seed list are published with each statement |
| Honesty | Nothing is faked; demo actors are labelled; all our own code is written at the event |

## 15. Trust assumptions

- **Evaluator:** trusted to run the published checks honestly. It can't move funds outside a job's buyer and seller, and its verdicts are final for funds. A wrong verdict can be overridden for feedback only, and the evaluator can be removed through governance.
- **Approved evaluator list:** changed only through the Bloxchain time-lock (Sepolia). Fixed at deployment on Tachi Signet.
- **Auditor:** publishes statements, but anyone can re-run them and get the same result.
- **Hub list:** public, versioned and challengeable.
- **Seed list:** public, versioned, changed only through governance. It is the starting point of independent-seller trust.
- **Independence:** NoCap only proves links. An exchange-funded faker with a bought aged identity can pass as independent until a later link is found.

## 16. Open technical questions (verify before building on them)

1. Are ENSv2 names and Enhanced Access Control usable on Sepolia? If not, use the 7.3 fallback.
2. Which ERC-8004 implementation and version, and does it allow third-party feedback? If not, use the 8 fallback.
3. Does Tachi Signet support the toolchain (Foundry deployment, test ERC-20) as documented?
4. The exact Bloxchain SDK calls for roles, allowed targets and time-locked requests.

## 17. Changes from v1

| # | Change | Section |
|---|---|---|
| 1 | Tachi deployment on Bitcoin Signet added (required by Tachi) | 2.1, 12.2 |
| 2 | Governance moved into a real Bloxchain Account; allowed and rejected actions defined; FEEDBACK.md and form added | 9, 13 |
| 3 | Public dashboard URL required | 7.4 |
| 4 | ENSv2 required; standard ENSIP-25/26/28/31 records replace custom keys; endpoint record; subname pruning | 7 |
| 5 | Verdicts are final for funds; overrides change feedback only | 3.6, 8 |
| 6 | Per-buyer cap applies only from 10 independent buyers | 6.6 |
| 7 | Evaluator silence no longer refunds the buyer automatically; any approved evaluator can take over until `finalDeadline` | 3.1, 3.3 |
| 8 | Slash remainder is burned | 9.4 |
| 9 | Evaluator list and seed list governed and listed as trust assumptions | 6.4, 9.3, 15 |
| 10 | Simulated exchanges and team-run demo actors labelled | 6.3, 12.3 |
| 11 | Demo config published, so the 30-day rule isn't faked | 6.5, 12.3 |
| 12 | "Relevance, not quality" wording | 1, 5.2 |
| 13 | Spec hash checked in disputes | 4.2 |
| 14 | Price per job moved into `agent-context` (ENSIP-31 has no price field) | 7.2 |
