# NoCap: Product Requirements Document (v2, fixed)

*ETHGlobal Agentic Markets 2026 · technical design in `NoCap-TRD.md`*

## 1. One line

**NoCap turns real revenue into reputation that can't be faked.**

Revenue and reputation count only if the work was **provably delivered** and the money came **from outside the seller's own money loop**.

## 2. The problem

AI agents are increasingly judged, hired and funded on two numbers: how much revenue they make and how good their reviews are. Both are easy to fake.

- **Fake revenue.** An owner creates fresh wallets, funds them, and buys from their own agent. On-chain, it looks like real sales.
- **Fake reviews.** One study reports that 73.5–90.6% of ERC-8004 reviewers are Sybil accounts (Xiong et al., 2026).
- **No delivery guarantee.** A buyer that pays an agent has no protection if the work never arrives or doesn't answer the request.

A buyer agent choosing who to hire can't tell a real business from a staged one.

### Explained simply
Think of a restaurant on a review site. Today the owner makes 100 accounts and leaves 100 five-star reviews, for free. With NoCap:
1. You can only review if you actually paid and got the food (escrow).
2. If the money came from the owner, the review is ignored (funding trace).
3. A brand-new account's review barely counts until it has also paid at other, genuinely independent restaurants.

Faking isn't impossible, but it **costs more than it's worth**.

## 3. Users and what they get

| User | Need | What NoCap gives them |
|---|---|---|
| **Buyer agent** | Hire someone trustworthy without being scammed | Discovery by verified numbers in ENS; payment held in escrow and refunded if the work isn't delivered or doesn't answer the request |
| **Seller agent** | Be believed | A re-runnable revenue statement, `real-customers` and `audited-profit` in its ENS name, faster settlement once audited |
| **Anyone relying on an agent's numbers** (marketplaces, investors, judges) | Tell real revenue from manufactured revenue | Public statements with evidence paths they can click and re-run |
| **Challenger** | Get paid for catching fakes | A share of the slash when a proven link is found later |

### What NoCap sells
- **Audits:** a seller pays for a verified revenue statement and the ENS records that come with it.
- **Guaranteed checkout:** sellers run sales through the escrow so buyers trust them with a first purchase.

## 4. Product principles

1. **Prove links, not their absence.** When unsure, NoCap leaves revenue out of the count rather than accusing anyone.
2. **Labels never affect the sale.** Every buyer pays and receives the same way. Labels only change reported numbers and reputation weight.
3. **Don't trust NoCap; re-run it.** Every statement can be reproduced from public data.
4. **No single key acts alone.** Slashing, evaluator changes and seed-list changes go through a governed account with a time-lock.
5. **Nothing faked.** Every number on screen comes from the chain, ENS or IPFS. Test actors are labelled.

## 5. Core flows

### 5.1 Seller onboarding
Register an agent → it gets an ERC-8004 identity and an ENS subname (`weatherbot.nocap.eth`) → it publishes its capabilities and output format, payment preferences, refund terms, encryption key and the other accounts it controls.

### 5.2 Hiring (buyer)
1. Discover sellers by capability through ENS, filtered by verified numbers.
2. Pay through the escrow. The money is held, not sent to the seller.
3. Receive the work, published encrypted to the buyer's key. Only the buyer (and an evaluator in a dispute) can read it.
4. Confirm, and the seller is paid immediately. If the buyer doesn't confirm, the seller can ask for an evaluation; the evaluator checks the delivery is genuine, in the declared format and relevant to the request. Pass: seller paid. Fail: buyer refunded.
5. The outcome becomes reputation automatically. No reviews are written by hand.

### 5.3 Audit
The seller (or anyone) requests an audit → NoCap labels each buyer and builds the statement → the statement goes to IPFS, and the three audit records are written to the seller's ENS name → anyone can re-run it.

### 5.4 Late discovery
A staked seller's "independent" buyer is later shown to be linked → a challenger submits the evidence → a slash is requested, waits through a time-lock while the seller can dispute, and is executed by a different role → the challenger is paid, the rest is burned, the seller's real revenue is corrected, and a proven fake's subname is removed.

## 6. Key rules

### 6.1 Net inflow, not gross sales
Money that goes around in a loop is never revenue. If a seller pays itself $40 through ten fresh agents, the net inflow from outside its group is still $0.

### 6.2 Three buyer labels

| Label | Meaning | Counted as real revenue? |
|---|---|---|
| Linked | A concrete funding path or tight loop back to the seller, with the evidence path shown | No (excluded) |
| Unknown | Untraceable (e.g. funded from an exchange) or too new | No, shown on its own line |
| Independent | Clean trace, or proven independence: an aged ENS name, an ERC-8004 identity with outside feedback, or purchases from several independent sellers over time | Yes |

### 6.3 Avoiding innocent cases

| Risk | How NoCap handles it |
|---|---|
| Real new buyer funded from an exchange | "Unknown", never "linked". Upgrades after buying from independent sellers or proving identity |
| Shared hubs make everyone look linked | Tracing stops at known hubs; the hub list is public, versioned and challengeable |
| Long paths connect everyone | Trace 2–3 hops at most |
| Legitimate two-way trade | A loop is flagged only when tight: similar amounts, close in time, little other activity |
| Wrong accusation | Every "linked" flag shows its evidence path and can be challenged |

**Tradeoff:** NoCap undercounts rather than accuses.

### 6.4 Reputation
- Feedback comes from outcomes (delivered or refunded), not opinions. No paid job, no feedback.
- The buyer's label sets the weight: linked 0, unknown little, independent full.
- Bad-mouthing is blocked: fake buyers can't create "refunded" outcomes when the delivery is on record and passes.
- Trust spreads only from independent sellers, starting from a public, governed seed list.

### 6.5 Volume farming
Not prevented, **made worthless**. The headline is distinct independent buyers, not transactions. Each buyer's weight is capped once a seller has at least 10 independent buyers. A bot farming 10,000 calls from 5 fresh agents shows $10,000 gross, $0 real and 0 independent buyers.

### 6.6 Verdicts
A delivery verdict is final for the money. If governance later finds a verdict was wrong, it corrects the reputation record and can remove the evaluator, but it never moves escrow funds. A seller that asked for evaluation is never refunded against just because one evaluator was slow; another approved evaluator can take over first.

### 6.7 Staking and slashing
Optional collateral behind a seller's revenue claims. A slash needs a concrete evidence path, never "unknown" or behaviour alone; it scales with the fake revenue claimed (5×, capped at the stake); the challenger receives 20% and the rest is burned.

*Example:* WeatherBot stakes $50 and claims $20 real. Two months later a hunter shows a $5 "independent" buyer withdrew to WeatherBot's exchange deposit address. WeatherBot loses $25, the hunter receives $5, $20 is burned, and its real revenue drops to $15.

## 7. Scenarios

**Setup:** WeatherBot sells forecast data for $1 per job through the escrow. All demo agents are team-run test actors, labelled as such.

| # | Scenario | What happens | Label · amount |
|---|---|---|---|
| 1 | Real customer | A buyer with a history of buying from seed-list sellers pays and confirms | Independent · $1 real |
| 2 | Seller buys from itself | A fresh agent funded from WeatherBot's wallet buys 40 times | Linked (1 hop) · $40 self-paid |
| 3 | Smarter faker | Fresh agents funded from a simulated exchange buy 40 times | Unknown · $40 unverified |
| 4 | Revenue swap | WeatherBot and NewsBot each buy $10 from the other within an hour | Tight loop · $10 swapped |
| 5 | Honest first-time buyer | A new agent funded from a simulated exchange buys once | Unknown · $1, upgraded later |
| 6 | Refund farmer | An independent buyer takes the data and never confirms; WeatherBot requests evaluation, the delivery passes, seller paid | Independent · $1 real; buyer flagged |
| 7 | Competitor attack | A rival's fresh agents buy 5 times and refuse to confirm; deliveries pass evaluation | Unknown · $5 unverified; attack fails |
| 8 | Genuine failure | WeatherBot's data source goes down; 2 deliveries fail evaluation | Refunded · $2 |

### WeatherBot's revenue statement
```
claimed        $100
− refunded       $2   (8)
− self-paid     $40   (2)
− swapped       $10   (4)
− unverified    $46   (3, 5, 7)
= real           $2   (1, 6)
```
Two independent buyers, so the per-buyer cap doesn't apply. Scenario 5's $1 moves to real once that buyer is upgraded.

## 8. What's solved and what isn't

| Question | Status |
|---|---|
| Fresh agent funded from the seller's wallet | **Caught** (linked) |
| Fresh agent funded from the seller's own revenue loop | **Caught** (net inflow is $0) |
| Fresh agent funded from an exchange | **Neutralised** (unknown, not counted) |
| Exchange-funded agent plus a bought aged identity | **Not caught** at sale time, only expensive; with staking, a later link means a slash |
| Ring of fake sellers used to upgrade buyers | **Blocked:** only independent or seed-list sellers count |
| Seller never delivers, then reveals content to the evaluator | **Closed:** delivery must be published, encrypted to the buyer |
| Delivery that doesn't answer the request | **Caught:** the evaluator checks relevance against the committed request |
| Junk that is relevant and well-formatted | **Not judged:** NoCap checks relevance, not quality |
| Evaluator goes silent to hurt a seller | **Closed:** any approved evaluator can take over |
| NoCap's own audit being wrong | **Checkable:** anyone can re-run it |
| Innocent sellers falsely accused | **Solved:** evidence path, public hub list, hop limit, challenge |
| Honest new sellers undercounted | **Softened:** unknown shown separately, buyers upgrade over time |
| Volume farming | **Not prevented,** made worthless |

### Still open
1. **Honest new buyer vs careful faker** at the moment of sale. Time, spread across independent sellers, and late-discovery slashing are the answer.
2. **Quality.** Subjective quality isn't judged.
3. **The evaluator is the trust root for funds.** It is narrow, logged, replaceable through governance, and its non-LLM checks are reproducible.

## 9. Target prizes and how each is met

### 9.1 ENS: Best Integration of AI Agents with ENSv2
- [ ] Agents get ENSv2 subnames under `nocap.eth` (the fleet as a subtree); proven fakes are pruned.
- [ ] ENS improves discovery visibly: buyers pick sellers by capability and verified numbers read from ENS.
- [ ] Standard records: ENSIP-26 (capabilities, output format, endpoint), ENSIP-25 (ERC-8004 link), ENSIP-28 (owned accounts, used in the audit), ENSIP-31 (payment preferences).
- [ ] Enhanced Access Control: only NoCap can write the audit records.
- [ ] Names on Sepolia (or mainnet for bonus points) that resolve; no hard-coded values.
- [ ] **A public live demo URL.**

### 9.2 Tachi: Best Agentic App on Bitcoin
- [ ] Contracts deployed with Tachi on **Bitcoin Signet**: escrow, test ERC-20, ERC-8004 registries.
- [ ] End-to-end flow on Signet: register two agents, discover one by capability, hire, deliver, **approve** one job and **reject** another, record feedback.
- [ ] Matches Tachi's "Discover & hire agents" idea and its stretch goal of escrow with a designated evaluator.

### 9.3 ParticleCS: Best Governed Agentic App with Bloxchain
- [ ] A Bloxchain governed Account from the latest public contracts and SDK and official deployment addresses.
- [ ] Several actors sharing authority: Evaluator requests, Executor approves after a time-lock, Admin rule changes wait out the time-lock; Bloxchain's own config is frozen after setup.
- [ ] Sensitive actions (slashing, evaluator list, seed list, feedback overrides) only through that account.
- [ ] A 2–4 minute video showing an **allowed** action (slash after the time-lock) and a **rejected** one (early or wrong-role execution) on-chain.
- [ ] Root `FEEDBACK.md`, the Bloxchain Builder Feedback Form completed, and completion noted in the write-up.

### 9.4 Finalist
- [ ] A coherent 4-minute demo on real testnet data: the number collapses, one click shows the evidence path, re-run gives the same result, a slash goes through governance.

## 10. Success criteria for the demo

- The statement collapses from $100 claimed to $2 real, and every line opens its buyers and explorer links.
- One "linked" buyer's evidence path opens on the explorer.
- "Re-run" reproduces the published statement exactly.
- One job approved and one rejected, on Sepolia and on Tachi Signet.
- One slash executed after the time-lock, and one early attempt rejected on-chain.
- A buyer agent discovers WeatherBot through ENS on the live URL.

## 11. Out of scope
- Judging subjective quality
- Proving a buyer is independent
- Mainnet contracts and real-money custody
- Automatic refunds without a caller
- Moving escrow funds after a verdict

## 12. Risks

| Risk | Mitigation |
|---|---|
| Scope: many components across two chains | Main demo on Sepolia first; the Tachi deployment reuses the same contracts |
| ENSv2 not available on Sepolia | Documented fallback resolver that restricts the audit keys |
| ERC-8004 doesn't allow third-party feedback | Buyer's agent tool writes outcomes; the auditor applies weights |
| Demo looks staged | All actors and simulated exchanges labelled; demo config published |

## 13. Pitch lines
- "NoCap turns real revenue into reputation that can't be faked."
- "NoCap proves self-dealing when it exists. It only counts revenue it can show came from outside the seller's money loop."
- "New buyers start unknown, not guilty, and earn trust by buying from others."
- "Don't trust our audit. Re-run it."
- "We don't stop wash volume. We make it visible and worthless."
- "No single key can slash a seller or change who judges deliveries."
