// TEMPORARY escrow ABI, hand-written from TRD 3.3 (functions) and 3.4 (events), with the state
// machine from TRD 3.1. Replace with A's Foundry output (contracts/out) once it exists.
// Types and indexed flags the TRD doesn't fix are D's guesses, listed in docs/handoff-D.md.

/** TRD 3.1. Solidity uint8 enum; None = 0 is an unknown jobId. */
export enum JobState {
  None = 0,
  Funded = 1,
  Submitted = 2,
  UnderEvaluation = 3,
  Completed = 4,
  Rejected = 5,
  Refunded = 6,
}

/** TRD 3.4, JobRefunded.reason. */
export enum RefundReason {
  Expiry = 0,
  NoConfirmation = 1,
  EvaluationTimeout = 2,
}

const jobId = { name: 'jobId', type: 'uint256' } as const
const indexedJobId = { ...jobId, indexed: true } as const

export const escrowAbi = [
  // TRD 3.3
  {
    type: 'function',
    name: 'fund',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'seller', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'expiry', type: 'uint64' },
      { name: 'specHash', type: 'bytes32' },
      { name: 'buyerEncKey', type: 'bytes' },
    ],
    outputs: [jobId],
  },
  {
    type: 'function',
    name: 'submit',
    stateMutability: 'nonpayable',
    inputs: [jobId, { name: 'deliveryCid', type: 'string' }, { name: 'ciphertextHash', type: 'bytes32' }],
    outputs: [],
  },
  { type: 'function', name: 'confirm', stateMutability: 'nonpayable', inputs: [jobId], outputs: [] },
  { type: 'function', name: 'requestEvaluation', stateMutability: 'nonpayable', inputs: [jobId], outputs: [] },
  {
    type: 'function',
    name: 'complete',
    stateMutability: 'nonpayable',
    inputs: [jobId, { name: 'reasonHash', type: 'bytes32' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'reject',
    stateMutability: 'nonpayable',
    inputs: [jobId, { name: 'reasonHash', type: 'bytes32' }],
    outputs: [],
  },
  { type: 'function', name: 'claimRefund', stateMutability: 'nonpayable', inputs: [jobId], outputs: [] },

  // TRD 3.4
  {
    type: 'event',
    name: 'JobFunded',
    inputs: [
      indexedJobId,
      { name: 'buyer', type: 'address', indexed: true },
      { name: 'seller', type: 'address', indexed: true },
      { name: 'evaluator', type: 'address', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'expiry', type: 'uint64', indexed: false },
      { name: 'specHash', type: 'bytes32', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'JobSubmitted',
    inputs: [
      indexedJobId,
      { name: 'deliveryCid', type: 'string', indexed: false },
      { name: 'ciphertextHash', type: 'bytes32', indexed: false },
      { name: 'confirmDeadline', type: 'uint64', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'EvaluationRequested',
    inputs: [
      indexedJobId,
      { name: 'evalDeadline', type: 'uint64', indexed: false },
      { name: 'finalDeadline', type: 'uint64', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'JobCompleted',
    inputs: [
      indexedJobId,
      { name: 'by', type: 'address', indexed: true },
      { name: 'reasonHash', type: 'bytes32', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'JobRejected',
    inputs: [
      indexedJobId,
      { name: 'evaluator', type: 'address', indexed: true },
      { name: 'reasonHash', type: 'bytes32', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'JobRefunded',
    inputs: [indexedJobId, { name: 'reason', type: 'uint8', indexed: false }],
  },
] as const

/**
 * PROPOSED, not in TRD 3.3: a view returning every TRD 3.2 field. Sellers need buyerEncKey to
 * encrypt (JobFunded doesn't carry it); tools and watchers need state and deadlines.
 * Pending A's answer (docs/handoff-D.md). Kept apart so escrowAbi stays exactly TRD 3.3.
 */
export const escrowGetJobAbi = [
  {
    type: 'function',
    name: 'getJob',
    stateMutability: 'view',
    inputs: [jobId],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'buyer', type: 'address' },
          { name: 'seller', type: 'address' },
          { name: 'evaluator', type: 'address' },
          { name: 'amount', type: 'uint256' },
          { name: 'specHash', type: 'bytes32' },
          { name: 'buyerEncKey', type: 'bytes' },
          { name: 'deliveryCid', type: 'string' },
          { name: 'ciphertextHash', type: 'bytes32' },
          { name: 'expiry', type: 'uint64' },
          { name: 'confirmDeadline', type: 'uint64' },
          { name: 'evalDeadline', type: 'uint64' },
          { name: 'finalDeadline', type: 'uint64' },
          { name: 'state', type: 'uint8' },
        ],
      },
    ],
  },
] as const
