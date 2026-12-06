/** Escrow events as deployed (contracts/src/Escrow.sol, TRD 3.4). Mirrors A's contract; change only with A. */
export const escrowEventsAbi = [
  {
    type: "event",
    name: "JobFunded",
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "buyer", type: "address", indexed: true },
      { name: "seller", type: "address", indexed: true },
      { name: "evaluator", type: "address", indexed: false },
      { name: "amount", type: "uint256", indexed: false },
      { name: "expiry", type: "uint64", indexed: false },
      { name: "specHash", type: "bytes32", indexed: false },
      { name: "buyerEncKey", type: "bytes", indexed: false },
    ],
  },
  {
    type: "event",
    name: "JobSubmitted",
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "deliveryCid", type: "string", indexed: false },
      { name: "ciphertextHash", type: "bytes32", indexed: false },
      { name: "confirmDeadline", type: "uint64", indexed: false },
    ],
  },
  {
    type: "event",
    name: "EvaluationRequested",
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "evalDeadline", type: "uint64", indexed: false },
      { name: "finalDeadline", type: "uint64", indexed: false },
    ],
  },
  {
    type: "event",
    name: "JobCompleted",
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "by", type: "address", indexed: true },
      { name: "reasonHash", type: "bytes32", indexed: false },
    ],
  },
  {
    type: "event",
    name: "JobRejected",
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "evaluator", type: "address", indexed: true },
      { name: "reasonHash", type: "bytes32", indexed: false },
    ],
  },
  {
    type: "event",
    name: "JobRefunded",
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "reason", type: "uint8", indexed: false },
    ],
  },
] as const;

export const erc20TransferAbi = [
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
] as const;

/** ERC-8004 events, official erc-8004/erc-8004-contracts (same in A's Tachi Lite registries). */
export const erc8004EventsAbi = [
  {
    type: "event",
    name: "Registered",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "agentURI", type: "string", indexed: false },
      { name: "owner", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "NewFeedback",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "clientAddress", type: "address", indexed: true },
      { name: "feedbackIndex", type: "uint64", indexed: false },
      { name: "value", type: "int128", indexed: false },
      { name: "valueDecimals", type: "uint8", indexed: false },
      { name: "indexedTag1", type: "string", indexed: true },
      { name: "tag1", type: "string", indexed: false },
      { name: "tag2", type: "string", indexed: false },
      { name: "endpoint", type: "string", indexed: false },
      { name: "feedbackURI", type: "string", indexed: false },
      { name: "feedbackHash", type: "bytes32", indexed: false },
    ],
  },
] as const;

/** C's governed Feedback record (TRD 3.6, 8): outcome 1 = Completed, 2 = Rejected. */
export const feedbackOverrideAbi = [
  {
    type: "event",
    name: "FeedbackOverridden",
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "outcome", type: "uint8", indexed: false },
    ],
  },
] as const;
