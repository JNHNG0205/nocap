import type { Address, Hex } from "@nocap/shared";

/** A value transfer the indexer saw. Addresses are lowercase. */
export interface Transfer {
  asset: "token" | "native";
  from: Address;
  to: Address;
  amount: bigint;
  tx: Hex;
  block: number;
  /** Position inside the block (log index for tokens, tx index for native). Orders transfers. */
  index: number;
  /** Block timestamp, unix seconds. */
  time: number;
}

export type JobState = "Funded" | "Submitted" | "UnderEvaluation" | "Completed" | "Rejected" | "Refunded";

/** An escrow job rebuilt from its events (TRD 3.4). */
export interface Job {
  jobId: number;
  buyer: Address;
  seller: Address;
  amount: bigint;
  state: JobState;
  fundTx: Hex;
  fundBlock: number;
  fundTime: number;
  /** Tx of JobCompleted / JobRejected / JobRefunded. */
  settleTx?: Hex;
  /** Completed by the buyer's own `confirm` (false: the seller had to request an evaluation). */
  confirmedByBuyer?: boolean;
}

export interface AccountMeta {
  /** Timestamp of the account's first transaction. Unknown means "not old". */
  firstSeen?: number;
  /** Timestamp the account's ENS name was registered. */
  ensCreatedAt?: number;
}

/** An ERC-8004 NewFeedback event. */
export interface Feedback {
  agentId: string;
  client: Address;
  value: bigint;
  valueDecimals: number;
  tag1: string;
  tag2: string;
  tx: Hex;
  block: number;
  index: number;
}

/** Everything the auditor reads from chain and ENS. */
export interface ChainData {
  chainId: number;
  fromBlock: number;
  toBlock: number;
  /** Timestamp of `toBlock`. All "older than" rules are measured from here, never the wall clock. */
  asOf: number;
  jobs: Job[];
  transfers: Transfer[];
  accounts: Record<Address, AccountMeta>;
  /** ENSIP-28 accounts each seller declares (with consent). */
  declared: Record<Address, Address[]>;
  ensNames: Record<Address, string>;
  /** ERC-8004 identities each job party registered (Registered.owner). */
  agentIds: Record<Address, string[]>;
  /** ERC-8004 feedback on those identities. */
  feedback: Feedback[];
  /** Governance outcome overrides from C's Feedback contract (TRD 3.6, 8). Never change funds or revenue. */
  overrides: Override[];
}

export interface Override {
  jobId: number;
  outcome: "completed" | "rejected";
  tx: Hex;
  block: number;
  index: number;
}

export interface HubList {
  version: number;
  hubs: { address: Address; type: string; name: string }[];
}

export interface SeedList {
  version: number;
  sellers: Address[];
}

export interface AuditConfig {
  maxHops: number;
  loopTolerance: number;
  loopWindowHours: number;
  minAgeDays: number;
  buyerCap: number;
  capMinBuyers: number;
  /** ERC-8004 feedback weight per buyer label (TRD 8). */
  feedbackWeights: { linked: number; unknown: number; independent: number };
  [key: string]: unknown;
}
