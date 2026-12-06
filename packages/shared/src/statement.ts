/** Revenue statement format (TRD 6.7). Produced by services/auditor, read by the dashboard and agent tools. */

import type { Address, Hex } from "viem";

export type { Address };

export type Label = "linked" | "unknown" | "independent";

/** Which rule of TRD 6.5 produced the label (1 = funding path â€¦ 6 = fallback). */
export type Rule = 1 | 2 | 3 | 4 | 5 | 6;

/** One hop of an evidence path. `jobId` is set when the hop is an escrow job (tx = its settlement). */
export interface EvidenceHop {
  from: Address;
  to: Address;
  tx: Hex;
  jobId?: number;
}

export interface StatementJob {
  jobId: number;
  state: "Funded" | "Submitted" | "UnderEvaluation" | "Completed" | "Rejected" | "Refunded";
  amount: number;
  fundTx: Hex;
  settleTx?: Hex;
}

export interface StatementBuyer {
  address: Address;
  label: Label;
  rule: Rule;
  /** For linked buyers: "self-paid" (rule 1) or "swapped" (rule 2). */
  linkType?: "self-paid" | "swapped";
  /** Completed amount from this buyer. */
  amount: number;
  /** Part of `amount` counted as real after the per-buyer cap (independent buyers only). */
  counted?: number;
  /**
   * Completed jobs this buyer never confirmed: the seller requested evaluation and the delivery passed.
   * Flags refund farming and competitor attacks (PRD 7, scenarios 6 and 7). Never changes the label.
   */
  unconfirmed?: number;
  jobs: StatementJob[];
  evidence: EvidenceHop[];
}

/** One ERC-8004 feedback entry the audit counted, weighted by the buyer's label (TRD 8). */
export interface ReputationEntry {
  jobId: number;
  client: Address;
  /** From the escrow job, not from the feedback's own value, unless governance overrode it. */
  outcome: "completed" | "rejected";
  label: Label;
  weight: number;
  tx: Hex;
  /** Set when a governance `Feedback.overrideOutcome` replaced the escrow outcome (TRD 3.6, 8): that tx. */
  overrideTx?: Hex;
}

export interface Reputation {
  agentIds: string[];
  entries: ReputationEntry[];
  /** Feedback not tied to a settled escrow job paid by that client: no paid job, no feedback (PRD 6.4). */
  ignored: number;
  /** Share of completed outcomes, 0–100, every entry weighted equally. Null without entries. */
  rawScore: number | null;
  /** The same, weighted by label and the per-buyer cap. Null when every weight is 0. */
  weightedScore: number | null;
}

export interface StatementTotals {
  claimed: number;
  refunded: number;
  selfPaid: number;
  swapped: number;
  unverified: number;
  real: number;
  /** Funded but not yet settled. Not in TRD 6.7; added so the lines sum to `claimed`. */
  pending: number;
}

/** Everything that is hashed. `generatedAt` and `auditorSignature` sit outside it (CLAUDE.md invariant 3). */
export interface StatementContent {
  seller: Address;
  ensName: string | null;
  /** ENSIP-28 owned accounts of `ensName` that verified at `period.toBlock`: part of the seller group (TRD 6.2). Absent when none. */
  declaredAccounts?: Address[];
  chainId: number;
  period: { fromBlock: number; toBlock: number };
  config: Record<string, unknown>;
  hubListHash: Hex;
  seedListHash: Hex;
  auditorVersion: string;
  totals: StatementTotals;
  /** Net token inflow into the seller group from non-group accounts over the period (TRD 6.6). */
  netInflow: number;
  independentBuyers: number;
  buyers: StatementBuyer[];
  reputation: Reputation;
}

export interface Statement extends StatementContent {
  statementHash: Hex;
  generatedAt: string;
  auditorSignature: Hex | null;
}

/** JSON with object keys sorted at every level, no whitespace. The only serialisation that is hashed. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "bigint") throw new Error("canonicalJson: convert bigint before serialising");
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("canonicalJson: non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
}
