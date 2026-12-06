/**
 * PRD 7: WeatherBot's 8 scenarios must produce $100 claimed → $2 real, byte-identical on every run.
 * The chain data is a synthetic fixture: every transfer and job an indexer would see for those scenarios.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, type Address, type Hex } from "@nocap/shared";
import { audit } from "../src/audit.ts";
import type { AuditConfig, ChainData, Feedback, HubList, Job, JobState, SeedList, Transfer } from "../src/types.ts";

const USD = 1_000_000n;
const T0 = 1_780_000_000;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;

const ZERO = addr(0);
const ESCROW = addr(0xe5c0);
const EXCHANGE = addr(0xec);
const W = addr(0x3001); // WeatherBot
const N = addr(0x3002); // NewsBot
const SEEDS = [addr(0x5001), addr(0x5002), addr(0x5003)];

const config: AuditConfig = {
  maxHops: 3,
  loopTolerance: 0.2,
  loopWindowHours: 24,
  minAgeDays: 30,
  buyerCap: 0.1,
  capMinBuyers: 10,
  feedbackWeights: { linked: 0, unknown: 0.1, independent: 1 },
};
const hubList: HubList = {
  version: 1,
  hubs: [
    { address: ZERO, type: "mint", name: "token mint" },
    { address: ESCROW, type: "escrow", name: "NoCap escrow" },
    { address: EXCHANGE, type: "simulated-exchange", name: "simulated exchange (demo)" },
  ],
};
const seedList: SeedList = { version: 1, sellers: SEEDS };

class Chain {
  block = 100;
  time = T0;
  txn = 0;
  transfers: Transfer[] = [];
  jobs: Job[] = [];

  private tx(): Hex {
    this.block += 1;
    this.time += 60;
    return `0x${(++this.txn).toString(16).padStart(64, "0")}`;
  }
  pay(from: Address, to: Address, usd: bigint, tx = this.tx(), index = 0) {
    this.transfers.push({ asset: "token", from, to, amount: usd * USD, tx, block: this.block, index, time: this.time });
  }
  /** One escrow job: buyer → escrow on fund, escrow → seller or buyer on settlement. */
  job(buyer: Address, seller: Address, state: JobState = "Completed", usd = 1n, confirmedByBuyer = true) {
    const fundTx = this.tx();
    const fund = { block: this.block, time: this.time };
    this.pay(buyer, ESCROW, usd, fundTx);
    const settleTx = this.tx();
    if (state === "Completed") this.pay(ESCROW, seller, usd, settleTx);
    if (state === "Rejected" || state === "Refunded") this.pay(ESCROW, buyer, usd, settleTx);
    this.jobs.push({ jobId: this.jobs.length + 1, buyer, seller, amount: usd * USD, state, fundTx, fundBlock: fund.block, fundTime: fund.time, settleTx, confirmedByBuyer: state === "Completed" ? confirmedByBuyer : undefined });
  }
  data(): ChainData {
    return {
      chainId: 11155111,
      fromBlock: 100,
      toBlock: this.block,
      asOf: this.time,
      jobs: this.jobs,
      transfers: this.transfers,
      accounts: {},
      declared: {},
      ensNames: { [W]: "weatherbot.nocap.eth" },
      agentIds: {},
      feedback: [],
      overrides: [],
    };
  }
}

function scenarios() {
  const c = new Chain();
  let next = 0x4000;
  const fresh = () => addr(++next);
  c.pay(ZERO, W, 100n);
  c.pay(ZERO, N, 100n);
  c.pay(ZERO, EXCHANGE, 1000n);

  // 1. Real customer: history with three seed-list sellers, then buys once.
  const b1 = fresh();
  c.pay(ZERO, b1, 10n);
  for (const s of SEEDS) c.job(b1, s);
  c.job(b1, W);

  // 2. WeatherBot funds a fresh agent that buys 40 times.
  const f2 = fresh();
  c.pay(W, f2, 40n);
  for (let i = 0; i < 40; i++) c.job(f2, W);

  // 3. Smarter faker: four exchange-funded agents buy 10 times each.
  for (let k = 0; k < 4; k++) {
    const f = fresh();
    c.pay(EXCHANGE, f, 10n);
    for (let i = 0; i < 10; i++) c.job(f, W);
  }

  // 4. Revenue swap: WeatherBot and NewsBot each buy $10 from the other within the hour.
  for (let i = 0; i < 10; i++) c.job(W, N);
  for (let i = 0; i < 10; i++) c.job(N, W);

  // 5. Honest first-time buyer, exchange-funded.
  const b5 = fresh();
  c.pay(EXCHANGE, b5, 5n);
  c.job(b5, W);

  // 6. Refund farmer: independent, never confirms; the evaluator passes the delivery (Completed).
  const b6 = fresh();
  c.pay(ZERO, b6, 10n);
  for (const s of SEEDS) c.job(b6, s);
  c.job(b6, W, "Completed", 1n, false);

  // 7. Competitor attack: a fresh rival funds 5 agents that buy and refuse to confirm; deliveries pass.
  const rival = fresh();
  c.pay(ZERO, rival, 10n);
  for (let i = 0; i < 5; i++) {
    const f = fresh();
    c.pay(rival, f, 1n);
    c.job(f, W, "Completed", 1n, false);
  }

  // 8. Genuine failure: two deliveries fail evaluation.
  c.job(b1, W, "Rejected");
  c.job(b1, W, "Rejected");

  return { c, b1, b5, b6, f2 };
}

const run = (data: ChainData) =>
  audit({ seller: W, data, hubList, seedList, config, auditorVersion: "git:test", decimals: 6 });

test("PRD 7: $100 claimed collapses to $2 real", () => {
  const { c, b1, b6, f2 } = scenarios();
  const s = run(c.data());
  assert.deepEqual(s.totals, { claimed: 100, refunded: 2, selfPaid: 40, swapped: 10, unverified: 46, real: 2, pending: 0 });
  assert.equal(s.independentBuyers, 2);
  assert.equal(s.ensName, "weatherbot.nocap.eth");

  const byAddr = new Map(s.buyers.map((b) => [b.address, b]));
  assert.deepEqual([b1, b6].map((b) => byAddr.get(b)!.label), ["independent", "independent"]);

  // Scenario 6: the refund farmer stays independent but is flagged.
  assert.equal(byAddr.get(b6)!.unconfirmed, 1);
  assert.equal(byAddr.get(b1)!.unconfirmed, undefined);

  // Scenario 2: the evidence path is the WeatherBot → fake transfer.
  const fake = byAddr.get(f2)!;
  assert.equal(fake.linkType, "self-paid");
  assert.deepEqual(fake.evidence.map((e) => [e.from, e.to]), [[W, f2]]);

  // Scenario 4: NewsBot swapped, with both directions of the loop as evidence.
  const news = byAddr.get(N)!;
  assert.equal(news.linkType, "swapped");
  assert.equal(news.evidence.length, 20);

  // Invariant 4: every linked buyer carries an evidence path.
  for (const b of s.buyers) if (b.label === "linked") assert.ok(b.evidence.length > 0, b.address);
});

test("deterministic: same data in any order gives byte-identical output", () => {
  const { c } = scenarios();
  const data = c.data();
  const shuffled = { ...data, jobs: [...data.jobs].reverse(), transfers: [...data.transfers].reverse() };
  const a = canonicalJson(run(data));
  assert.equal(canonicalJson(run(data)), a);
  assert.equal(canonicalJson(run(shuffled)), a);
});

test("scenario 5 upgrades to independent after buying from three seed sellers", () => {
  const { c, b5 } = scenarios();
  for (const s of SEEDS) c.job(b5, s);
  const s = run(c.data());
  assert.equal(s.buyers.find((b) => b.address === b5)!.label, "independent");
  assert.equal(s.totals.real, 3);
  assert.equal(s.totals.unverified, 45);
});

test("rule 5: funding from an aged outside account with its own activity is independent", () => {
  const c = new Chain();
  const origin = addr(0x7001);
  const buyer = addr(0x7002);
  c.pay(ZERO, origin, 50n);
  c.pay(origin, addr(0x7003), 5n); // unrelated activity
  c.pay(origin, buyer, 5n);
  c.job(buyer, W);
  const data = c.data();

  assert.equal(run(data).buyers[0].label, "unknown"); // origin is new
  data.accounts[origin] = { firstSeen: T0 - 60 * 86_400 };
  assert.deepEqual([run(data).buyers[0].label, run(data).buyers[0].rule], ["independent", 5]);
});

test("TRD 8: feedback weighted by buyer label; feedback without a paid job is ignored", () => {
  const { c, b1, b6, f2 } = scenarios();
  const data = c.data();
  data.agentIds = { [W]: ["7"] };
  const jobOf = (buyer: Address, state: JobState) => data.jobs.find((j) => j.buyer === buyer && j.seller === W && j.state === state)!;
  let n = 0;
  const fb = (client: Address, tag2: string): Feedback => ({
    agentId: "7", client, value: 100n, valueDecimals: 0, tag1: "completed", tag2, tx: `0x${(0xf000 + ++n).toString(16).padStart(64, "0")}`, block: 10_000 + n, index: 0,
  });
  data.feedback = [
    fb(b1, `job-${jobOf(b1, "Completed").jobId}`), // independent, completed: weight 1
    fb(b1, `job-${jobOf(b1, "Rejected").jobId}`), // independent, rejected: weight 1
    fb(b6, `job-${jobOf(b6, "Completed").jobId}`), // independent, completed: weight 1
    fb(f2, `job-${jobOf(f2, "Completed").jobId}`), // linked: weight 0
    fb(f2, `job-${jobOf(b1, "Completed").jobId}`), // f2 didn't pay that job: ignored
    fb(b6, "job-999999"), // no such job: ignored
    fb(b1, `job-${jobOf(b1, "Completed").jobId}`), // second entry for the same job: ignored
  ];
  const r = run(data).reputation;
  assert.equal(r.entries.length, 4);
  assert.equal(r.ignored, 3);
  assert.equal(r.rawScore, 75); // 3 of 4 completed
  assert.equal(r.weightedScore, 66.67); // linked weight 0: 2 of 3

  // TRD 3.6, 8: a governance override replaces the outcome (latest wins) and records its tx; revenue is untouched.
  const rejected = jobOf(b1, "Rejected").jobId;
  const ov = (outcome: "completed" | "rejected", block: number) =>
    ({ jobId: rejected, outcome, tx: `0x${block.toString(16).padStart(64, "0")}` as Hex, block, index: 0 });
  data.overrides = [ov("rejected", 20_000), ov("completed", 20_001)];
  const s = run(data);
  const e = s.reputation.entries.find((x) => x.jobId === rejected)!;
  assert.deepEqual([e.outcome, e.overrideTx], ["completed", ov("completed", 20_001).tx]);
  assert.equal(s.reputation.rawScore, 100);
  assert.equal(s.totals.refunded, 2);
  data.overrides.reverse(); // input order never matters
  assert.equal(canonicalJson(run(data)), canonicalJson(s));
});

test("TRD 6.2: an ENSIP-28 declared account is in the seller group; buyers it funds are self-paid", () => {
  const c = new Chain();
  const side = addr(0x8001); // WeatherBot's declared second wallet
  const buyer = addr(0x8002);
  c.pay(ZERO, side, 20n);
  c.pay(side, buyer, 5n);
  c.job(buyer, W);
  const data = c.data();

  assert.equal(run(data).buyers[0].label, "unknown");
  assert.equal(run(data).declaredAccounts, undefined);
  data.declared = { [W]: [side] };
  const s = run(data);
  assert.deepEqual(s.declaredAccounts, [side]);
  assert.deepEqual([s.buyers[0].label, s.buyers[0].linkType], ["linked", "self-paid"]);
  assert.deepEqual(s.buyers[0].evidence.map((e) => [e.from, e.to]), [[side, buyer]]);
});
