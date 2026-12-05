// PROVISIONAL (tech §5). Role A owns the real Escrow ABI; replace this file with A's generated ABI
// (forge inspect Escrow abi) when it is published. Only the members the evaluator depends on are here.

/** §5 `enum JobState`, uint8 0..5. */
export const JobState = {
  Funded: 0,
  Submitted: 1,
  UnderEvaluation: 2,
  Completed: 3,
  Rejected: 4,
  Refunded: 5,
} as const
export type JobState = (typeof JobState)[keyof typeof JobState]

const job = {
  name: '',
  type: 'tuple',
  internalType: 'struct Escrow.Job',
  components: [
    { name: 'buyer', type: 'address', internalType: 'address' },
    { name: 'seller', type: 'address', internalType: 'address' },
    { name: 'evaluator', type: 'address', internalType: 'address' },
    { name: 'amount', type: 'uint256', internalType: 'uint256' },
    { name: 'specHash', type: 'bytes32', internalType: 'bytes32' },
    { name: 'buyerEncKey', type: 'bytes', internalType: 'bytes' },
    { name: 'deliveryCid', type: 'string', internalType: 'string' },
    { name: 'ciphertextHash', type: 'bytes32', internalType: 'bytes32' },
    { name: 'expiry', type: 'uint64', internalType: 'uint64' },
    { name: 'confirmDeadline', type: 'uint64', internalType: 'uint64' },
    { name: 'evalDeadline', type: 'uint64', internalType: 'uint64' },
    { name: 'finalDeadline', type: 'uint64', internalType: 'uint64' },
    { name: 'state', type: 'uint8', internalType: 'enum Escrow.JobState' },
  ],
} as const

const verdictInputs = [
  { name: 'jobId', type: 'uint256', internalType: 'uint256' },
  { name: 'reasonHash', type: 'bytes32', internalType: 'bytes32' },
] as const

export const escrowAbi = [
  {
    type: 'function',
    name: 'getJob',
    inputs: [{ name: 'jobId', type: 'uint256', internalType: 'uint256' }],
    outputs: [job],
    stateMutability: 'view',
  },
  { type: 'function', name: 'complete', inputs: verdictInputs, outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'reject', inputs: verdictInputs, outputs: [], stateMutability: 'nonpayable' },
  {
    type: 'event',
    name: 'EvaluationRequested',
    inputs: [
      { name: 'jobId', type: 'uint256', indexed: true, internalType: 'uint256' },
      { name: 'evalDeadline', type: 'uint64', indexed: false, internalType: 'uint64' },
      { name: 'finalDeadline', type: 'uint64', indexed: false, internalType: 'uint64' },
    ],
    anonymous: false,
  },
] as const
