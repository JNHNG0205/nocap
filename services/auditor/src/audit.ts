/**
 * The revenue audit (TRD 6.2–6.7) as a pure function of chain data, hub list, seed list and config.
 * Deterministic (CLAUDE.md invariant 3): no clock, no randomness, every iteration over a sorted list.
 */
import { keccak256, stringToBytes } from "viem";
import {
  canonicalJson,
  type Address,
  type EvidenceHop,
  type Hex,
  type Label,
  type Reputation,
  type ReputationEntry,
  type Rule,
  type Statement,
  type StatementBuyer,
  type StatementContent,
} from "@nocap/shared";
import type { AuditConfig, ChainData, HubList, Job, SeedList, Transfer } from "./types.ts";

const DAY = 86_400;
const PPM = 1_000_000n;
const ppm = (x: number) => BigInt(Math.round(x * 1e6));
const lc = (a: string) => a.toLowerCase() as Address;
const byStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = <T extends string>(xs: Iterable<T>) => [...new Set(xs)].sort(byStr);
const cmpT = (a: Transfer, b: Transfer) => a.block - b.block || a.index - b.index || byStr(a.tx, b.tx);
const hop = (t: Transfer): EvidenceHop => ({ from: t.from, to: t.to, tx: t.tx });
const jobHop = (j: Job): EvidenceHop => ({ from: j.buyer, to: j.seller, tx: j.settleTx ?? j.fundTx, jobId: j.jobId });

export const hashJson = (v: unknown): Hex => keccak256(stringToBytes(canonicalJson(v)));

interface BuyerLabel {
  label: Label;
  rule: Rule;
  linkType?: "self-paid" | "swapped";
  evidence: EvidenceHop[];
}

class Auditor {
  private out = new Map<Address, Transfer[]>();
  private inc = new Map<Address, Transfer[]>();
  private hubs: Set<Address>;
  private seeds: Set<Address>;
  private jobs: Job[];
  private reachMemo = new Map<string, Map<Address, Transfer[]>>();

  constructor(
    private data: ChainData,
    hubList: HubList,
    seedList: SeedList,
    private cfg: AuditConfig,
  ) {
    this.hubs = new Set(hubList.hubs.map((h) => lc(h.address)));
    this.seeds = new Set(seedList.sellers.map(lc));
    this.jobs = data.jobs
      .filter((j) => j.fundBlock <= data.toBlock)
      .map((j) => ({ ...j, buyer: lc(j.buyer), seller: lc(j.seller) }))
      .sort((a, b) => a.jobId - b.jobId);
    const transfers = data.transfers
      .filter((t) => t.block <= data.toBlock)
      .map((t) => ({ ...t, from: lc(t.from), to: lc(t.to) }))
      .sort(cmpT);
    for (const t of transfers) {
      if (!this.out.has(t.from)) this.out.set(t.from, []);
      if (!this.inc.has(t.to)) this.inc.set(t.to, []);
      this.out.get(t.from)!.push(t);
      this.inc.get(t.to)!.push(t);
    }
  }

  private get oldBefore() {
    return this.data.asOf - this.cfg.minAgeDays * DAY;
  }

  /**
   * Accounts reachable from `sources` in at most maxHops transfers, never through a hub, each hop
   * strictly later ("fwd") or earlier ("back") than the one before. For each account: the fewest-hop
   * path, earliest (fwd) / latest (back) arrival. Back paths are in backward order.
   */
  private reach(sources: Address[], dir: "fwd" | "back"): Map<Address, Transfer[]> {
    const key = `${dir}:${sorted(sources).join(",")}`;
    const memo = this.reachMemo.get(key);
    if (memo) return memo;
    const src = new Set(sources);
    const edges = dir === "fwd" ? this.out : this.inc;
    const after = (t: Transfer, last: Transfer) => (dir === "fwd" ? cmpT(t, last) > 0 : cmpT(t, last) < 0);
    const found = new Map<Address, Transfer[]>();
    let frontier = new Map<Address, Transfer[]>(sorted(sources).map((s) => [s, []]));
    for (let h = 0; h < this.cfg.maxHops && frontier.size > 0; h++) {
      const next = new Map<Address, Transfer[]>();
      for (const u of sorted(frontier.keys())) {
        const path = frontier.get(u)!;
        const last = path.at(-1);
        for (const t of edges.get(u) ?? []) {
          if (last && !after(t, last)) continue;
          const v = dir === "fwd" ? t.to : t.from;
          if (v === u || src.has(v) || this.hubs.has(v)) continue;
          const prev = next.get(v);
          if (!prev || after(prev.at(-1)!, t)) next.set(v, [...path, t]);
        }
      }
      for (const v of sorted(next.keys())) if (!found.has(v)) found.set(v, next.get(v)!);
      frontier = next;
    }
    this.reachMemo.set(key, found);
    return found;
  }

  private linked(a: Address, b: Address) {
    return this.reach([a], "fwd").has(b) || this.reach([b], "fwd").has(a);
  }

  /** TRD 6.5 rule 2: a tight loop of payments between the buyer and the seller group. */
  private tightLoop(b: Address, group: Set<Address>): EvidenceHop[] | null {
    type Ev = { time: number; kind: "fwd" | "rev" | "other"; amount: bigint; tx: Hex; hop?: EvidenceHop };
    const evs: Ev[] = [];
    for (const j of this.jobs) {
      if (j.buyer === b && group.has(j.seller) && j.state === "Completed")
        evs.push({ time: j.fundTime, kind: "fwd", amount: j.amount, tx: j.fundTx, hop: jobHop(j) });
      else if (j.buyer === b && !group.has(j.seller))
        evs.push({ time: j.fundTime, kind: "other", amount: j.amount, tx: j.fundTx });
      else if (j.seller === b && group.has(j.buyer) && j.state === "Completed")
        evs.push({ time: j.fundTime, kind: "rev", amount: j.amount, tx: j.fundTx, hop: jobHop(j) });
    }
    for (const t of this.inc.get(b) ?? [])
      if (t.asset === "token" && group.has(t.from))
        evs.push({ time: t.time, kind: "rev", amount: t.amount, tx: t.tx, hop: hop(t) });
    for (const t of this.out.get(b) ?? [])
      if (t.asset === "token" && !group.has(t.to) && !this.hubs.has(t.to))
        evs.push({ time: t.time, kind: "other", amount: t.amount, tx: t.tx });
    evs.sort((x, y) => x.time - y.time || byStr(x.tx, y.tx) || byStr(x.kind, y.kind));

    const tol = ppm(this.cfg.loopTolerance);
    const window = this.cfg.loopWindowHours * 3600;
    for (let i = 0; i < evs.length; i++) {
      const inWin = evs.filter((e) => e.time >= evs[i].time && e.time <= evs[i].time + window);
      const sum = (k: Ev["kind"]) => inWin.filter((e) => e.kind === k).reduce((s, e) => s + e.amount, 0n);
      const [f, r, o] = [sum("fwd"), sum("rev"), sum("other")];
      if (f === 0n || r === 0n) continue;
      const diff = f > r ? f - r : r - f;
      const max = f > r ? f : r;
      if (diff * PPM <= tol * max && o * PPM <= tol * f)
        return inWin.filter((e) => e.hop).map((e) => e.hop!);
    }
    return null;
  }

  /** TRD 6.5 rule 4: completed jobs with 3+ distinct trusted sellers independent of this seller and each other. */
  private boughtFromIndependent(b: Address, seller: Address, group: Set<Address>, reached: Map<Address, unknown>, trusted: Set<Address>) {
    const bought = sorted(this.jobs.filter((j) => j.buyer === b && j.state === "Completed").map((j) => j.seller));
    const order = [...bought.filter((s) => this.seeds.has(s)), ...bought.filter((s) => !this.seeds.has(s))];
    const picked: Address[] = [];
    for (const t of order) {
      if (t === seller || !trusted.has(t) || group.has(t) || reached.has(t)) continue;
      if (!this.seeds.has(t) && (this.linked(t, seller) || picked.some((p) => this.linked(t, p)))) continue;
      picked.push(t);
    }
    return picked.length >= 3;
  }

  /** TRD 6.5 rule 5: funding traces to an aged non-hub origin outside the group with unrelated activity. */
  private cleanOrigin(b: Address, group: Set<Address>) {
    for (const o of sorted(this.reach([b], "back").keys())) {
      if (group.has(o)) continue;
      const seen = this.data.accounts[o]?.firstSeen;
      if (seen === undefined || seen > this.oldBefore) continue;
      const parties = [...(this.out.get(o) ?? []).map((t) => t.to), ...(this.inc.get(o) ?? []).map((t) => t.from)];
      if (parties.some((p) => p !== b && !group.has(p))) return true;
    }
    return false;
  }

  /** Labels every buyer of `seller` (TRD 6.5) and returns the final seller group (TRD 6.2). */
  labelBuyers(seller: Address, trusted: Set<Address>) {
    const group = new Set<Address>([seller, ...(this.data.declared[seller] ?? []).map(lc)]);
    const groupEvidence = new Map<Address, EvidenceHop[]>([...group].map((a) => [a, []]));
    const buyers = sorted(this.jobs.filter((j) => j.seller === seller).map((j) => j.buyer));
    const labels = new Map<Address, BuyerLabel>();
    const link = (b: Address, linkType: "self-paid" | "swapped", evidence: EvidenceHop[]) => {
      labels.set(b, { label: "linked", rule: linkType === "self-paid" ? 1 : 2, linkType, evidence });
      group.add(b);
      groupEvidence.set(b, evidence);
    };

    // The seller (or a declared account) buying from itself: the job is the evidence.
    for (const b of buyers)
      if (group.has(b)) link(b, "self-paid", this.jobs.filter((j) => j.buyer === b && j.seller === seller).map(jobHop));

    // Rules 1 and 2, repeated because every newly linked buyer joins the group.
    for (let changed = true; changed; ) {
      changed = false;
      const reached = this.reach([...group], "fwd");
      for (const b of buyers) {
        const path = reached.get(b);
        if (labels.has(b) || !path) continue;
        link(b, "self-paid", [...groupEvidence.get(path[0].from)!, ...path.map(hop)]);
        changed = true;
      }
      if (changed) continue;
      for (const b of buyers) {
        if (labels.has(b)) continue;
        const loop = this.tightLoop(b, group);
        if (!loop) continue;
        link(b, "swapped", loop);
        changed = true;
      }
    }

    const reached = this.reach([...group], "fwd");
    for (const b of buyers) {
      if (labels.has(b)) continue;
      const meta = this.data.accounts[b] ?? {};
      // Rule 3 sources: clients of feedback on the buyer's own identities, outside the seller's reach.
      const ids = new Set(this.data.agentIds[b] ?? []);
      const feedback = sorted(this.data.feedback.filter((f) => ids.has(f.agentId)).map((f) => lc(f.client))).filter(
        (a) => a !== b && !group.has(a) && !reached.has(a),
      );
      const rule: Rule | null =
        (meta.ensCreatedAt !== undefined && meta.ensCreatedAt <= this.oldBefore) || feedback.length >= 2
          ? 3
          : this.boughtFromIndependent(b, seller, group, reached, trusted)
            ? 4
            : this.cleanOrigin(b, group)
              ? 5
              : null;
      labels.set(b, rule ? { label: "independent", rule, evidence: [] } : { label: "unknown", rule: 6, evidence: [] });
    }
    return { labels, group };
  }

  /**
   * Sellers that count for rule 4: the seed list, plus every seller whose completed revenue is mostly
   * from independent buyers. Grows monotonically, so iterating to a fixed point is order-independent.
   */
  trustedSellers() {
    const trusted = new Set(this.seeds);
    const sellers = sorted(this.jobs.map((j) => j.seller));
    for (let changed = true; changed; ) {
      changed = false;
      const add: Address[] = [];
      for (const s of sellers) {
        if (trusted.has(s)) continue;
        const { labels } = this.labelBuyers(s, trusted);
        let total = 0n;
        let indep = 0n;
        for (const j of this.jobs)
          if (j.seller === s && j.state === "Completed") {
            total += j.amount;
            if (labels.get(j.buyer)!.label === "independent") indep += j.amount;
          }
        if (total > 0n && indep * 2n > total) add.push(s);
      }
      for (const s of add) trusted.add(s);
      changed = add.length > 0;
    }
    return trusted;
  }

  /** Net token inflow into the group from non-group accounts over the period (TRD 6.6). */
  netInflow(group: Set<Address>) {
    let net = 0n;
    for (const list of this.out.values())
      for (const t of list) {
        if (t.asset !== "token" || t.block < this.data.fromBlock) continue;
        if (group.has(t.to) && !group.has(t.from)) net += t.amount;
        if (group.has(t.from) && !group.has(t.to)) net -= t.amount;
      }
    return net;
  }

  jobsOf(seller: Address) {
    return this.jobs.filter((j) => j.seller === seller);
  }
}

export interface AuditInput {
  seller: Address;
  data: ChainData;
  hubList: HubList;
  seedList: SeedList;
  config: AuditConfig;
  /** e.g. "git:<commit>". */
  auditorVersion: string;
  /** Token decimals, read from the token contract. */
  decimals: number;
}

/**
 * Outcome-based reputation (TRD 8): one entry per settled job, taken from ERC-8004 feedback whose tag2 is
 * `job-<id>` and whose client paid that job. Weighted by the buyer's label, then the per-buyer cap.
 */
function reputation(
  seller: Address,
  data: ChainData,
  jobs: Job[],
  labels: Map<Address, BuyerLabel>,
  config: AuditConfig,
  capApplies: boolean,
): Reputation {
  const ids = new Set(data.agentIds[seller] ?? []);
  const byId = new Map(jobs.map((j) => [j.jobId, j]));
  // A governance override replaces the job's outcome (TRD 3.6, 8); the latest one per job wins.
  const overrideOf = new Map(
    [...data.overrides].sort((x, y) => x.block - y.block || x.index - y.index || byStr(x.tx, y.tx)).map((o) => [o.jobId, o]),
  );
  const counted = new Set<number>();
  const entries: ReputationEntry[] = [];
  let ignored = 0;
  const feedback = data.feedback
    .filter((f) => ids.has(f.agentId))
    .sort((x, y) => x.block - y.block || x.index - y.index || byStr(x.tx, y.tx));
  for (const f of feedback) {
    const j = byId.get(Number(/^job-(\d+)$/.exec(f.tag2)?.[1]));
    if (!j || j.buyer !== lc(f.client) || (j.state !== "Completed" && j.state !== "Rejected") || counted.has(j.jobId)) {
      ignored++;
      continue;
    }
    counted.add(j.jobId);
    const label = labels.get(j.buyer)!.label;
    const o = overrideOf.get(j.jobId);
    entries.push({
      jobId: j.jobId,
      client: j.buyer,
      outcome: o?.outcome ?? (j.state === "Completed" ? "completed" : "rejected"),
      label,
      weight: config.feedbackWeights[label],
      tx: f.tx,
      overrideTx: o?.tx,
    });
  }
  entries.sort((x, y) => x.jobId - y.jobId);

  // Per-buyer cap (TRD 8, rule from 6.6): one buyer carries at most buyerCap of the total weight.
  const weightOf = new Map<Address, number>();
  for (const e of entries) weightOf.set(e.client, (weightOf.get(e.client) ?? 0) + e.weight);
  const total = [...weightOf.values()].reduce((s, w) => s + w, 0);
  const scale = (c: Address) => {
    const w = weightOf.get(c)!;
    return capApplies && w > config.buyerCap * total ? (config.buyerCap * total) / w : 1;
  };
  const score = (w: (e: ReputationEntry) => number) => {
    const sum = entries.reduce((s, e) => s + w(e), 0);
    if (sum === 0) return null;
    const good = entries.reduce((s, e) => s + (e.outcome === "completed" ? w(e) : 0), 0);
    return Math.round((good / sum) * 10_000) / 100;
  };
  return {
    agentIds: sorted(ids),
    entries,
    ignored,
    rawScore: score(() => 1),
    weightedScore: score((e) => e.weight * scale(e.client)),
  };
}

/** Builds the hashed part of a revenue statement (TRD 6.6, 6.7). */
export function audit(input: AuditInput): StatementContent {
  const { data, config } = input;
  const seller = lc(input.seller);
  const a = new Auditor(data, input.hubList, input.seedList, config);
  const { labels, group } = a.labelBuyers(seller, a.trustedSellers());
  const scale = 10 ** input.decimals;
  const num = (x: bigint) => Number(x) / scale;

  const t = { claimed: 0n, refunded: 0n, selfPaid: 0n, swapped: 0n, unverified: 0n, real: 0n, pending: 0n };
  const perBuyer = new Map<Address, { amount: bigint; jobs: Job[] }>();
  for (const j of a.jobsOf(seller)) {
    t.claimed += j.amount;
    const entry = perBuyer.get(j.buyer) ?? { amount: 0n, jobs: [] };
    entry.jobs.push(j);
    perBuyer.set(j.buyer, entry);
    if (j.state === "Rejected" || j.state === "Refunded") t.refunded += j.amount;
    else if (j.state !== "Completed") t.pending += j.amount;
    else entry.amount += j.amount;
  }

  const buyerAddrs = sorted(perBuyer.keys());
  const independent = buyerAddrs.filter((b) => labels.get(b)!.label === "independent");
  const rawReal = independent.reduce((s, b) => s + perBuyer.get(b)!.amount, 0n);
  // Per-buyer cap only from capMinBuyers independent buyers; the excess is unverified.
  const cap = independent.length >= config.capMinBuyers ? (rawReal * ppm(config.buyerCap)) / PPM : null;
  const counted = new Map<Address, bigint>();
  for (const b of independent) {
    const amt = perBuyer.get(b)!.amount;
    counted.set(b, cap !== null && amt > cap ? cap : amt);
  }

  for (const b of buyerAddrs) {
    const { amount } = perBuyer.get(b)!;
    const l = labels.get(b)!;
    if (l.linkType === "self-paid") t.selfPaid += amount;
    else if (l.linkType === "swapped") t.swapped += amount;
    else if (l.label === "unknown") t.unverified += amount;
    else {
      t.real += counted.get(b)!;
      t.unverified += amount - counted.get(b)!;
    }
  }

  // Net inflow check: real revenue can't exceed what actually came in from outside the group.
  const netInflow = a.netInflow(group);
  const realCeiling = netInflow > 0n ? netInflow : 0n;
  if (t.real > realCeiling) {
    t.unverified += t.real - realCeiling;
    t.real = realCeiling;
  }

  const buyers: StatementBuyer[] = buyerAddrs.map((b) => {
    const l = labels.get(b)!;
    const { amount, jobs } = perBuyer.get(b)!;
    const unconfirmed = jobs.filter((j) => j.state === "Completed" && j.confirmedByBuyer === false).length;
    return {
      address: b,
      label: l.label,
      rule: l.rule,
      linkType: l.linkType,
      amount: num(amount),
      counted: counted.has(b) ? num(counted.get(b)!) : undefined,
      unconfirmed: unconfirmed > 0 ? unconfirmed : undefined,
      jobs: jobs.map((j) => ({ jobId: j.jobId, state: j.state, amount: num(j.amount), fundTx: j.fundTx, settleTx: j.settleTx })),
      evidence: l.evidence,
    };
  });

  return {
    seller,
    ensName: data.ensNames[seller] ?? null,
    declaredAccounts: data.declared[seller]?.length ? sorted(data.declared[seller].map(lc)) : undefined,
    chainId: data.chainId,
    period: { fromBlock: data.fromBlock, toBlock: data.toBlock },
    config,
    hubListHash: hashJson(input.hubList),
    seedListHash: hashJson(input.seedList),
    auditorVersion: input.auditorVersion,
    totals: {
      claimed: num(t.claimed),
      refunded: num(t.refunded),
      selfPaid: num(t.selfPaid),
      swapped: num(t.swapped),
      unverified: num(t.unverified),
      real: num(t.real),
      pending: num(t.pending),
    },
    netInflow: num(netInflow),
    independentBuyers: independent.length,
    buyers,
    reputation: reputation(seller, data, a.jobsOf(seller), labels, config, cap !== null),
  };
}

/** Adds the hash and the fields that sit outside it. The signature comes with publishing. */
export function finalize(content: StatementContent, generatedAt: string): Statement {
  return { ...content, statementHash: hashJson(content), generatedAt, auditorSignature: null };
}
