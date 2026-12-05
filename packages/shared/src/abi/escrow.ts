// Role A's Escrow (contracts/src/Escrow.sol) and EvaluatorRegistry (contracts/src/EvaluatorRegistry.sol):
// only the members the evaluator uses, copied from `forge inspect Escrow abi --json`. test/abi.test.ts checks
// each entry against contracts/out when it is built. buyerEncKey and deliveryCid are not in storage: read them
// from JobFunded / JobSubmitted logs.

/** Escrow.sol `enum State`, uint8. */
export const JobState = {
  None: 0,
  Funded: 1,
  Submitted: 2,
  UnderEvaluation: 3,
  Completed: 4,
  Rejected: 5,
  Refunded: 6,
} as const
export type JobState = (typeof JobState)[keyof typeof JobState]

const verdictInputs = [
  { name: 'jobId', type: 'uint256', internalType: 'uint256' },
  { name: 'reasonHash', type: 'bytes32', internalType: 'bytes32' },
] as const

export const escrowAbi = [
  {
    type: 'function',
    name: 'jobs',
    inputs: [{ name: '', type: 'uint256', internalType: 'uint256' }],
    outputs: [
      { name: 'buyer', type: 'address', internalType: 'address' },
      { name: 'seller', type: 'address', internalType: 'address' },
      { name: 'evaluator', type: 'address', internalType: 'address' },
      { name: 'amount', type: 'uint256', internalType: 'uint256' },
      { name: 'specHash', type: 'bytes32', internalType: 'bytes32' },
      { name: 'ciphertextHash', type: 'bytes32', internalType: 'bytes32' },
      { name: 'expiry', type: 'uint64', internalType: 'uint64' },
      { name: 'confirmDeadline', type: 'uint64', internalType: 'uint64' },
      { name: 'evalDeadline', type: 'uint64', internalType: 'uint64' },
      { name: 'finalDeadline', type: 'uint64', internalType: 'uint64' },
      { name: 'state', type: 'uint8', internalType: 'enum Escrow.State' },
    ],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'registry',
    inputs: [],
    outputs: [{ name: '', type: 'address', internalType: 'contract EvaluatorRegistry' }],
    stateMutability: 'view',
  },
  { type: 'function', name: 'complete', inputs: verdictInputs, outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'reject', inputs: verdictInputs, outputs: [], stateMutability: 'nonpayable' },
  {
    type: 'event',
    name: 'JobFunded',
    inputs: [
      { name: 'jobId', type: 'uint256', indexed: true, internalType: 'uint256' },
      { name: 'buyer', type: 'address', indexed: true, internalType: 'address' },
      { name: 'seller', type: 'address', indexed: true, internalType: 'address' },
      { name: 'evaluator', type: 'address', indexed: false, internalType: 'address' },
      { name: 'amount', type: 'uint256', indexed: false, internalType: 'uint256' },
      { name: 'expiry', type: 'uint64', indexed: false, internalType: 'uint64' },
      { name: 'specHash', type: 'bytes32', indexed: false, internalType: 'bytes32' },
      { name: 'buyerEncKey', type: 'bytes', indexed: false, internalType: 'bytes' },
    ],
    anonymous: false,
  },
  {
    type: 'event',
    name: 'JobSubmitted',
    inputs: [
      { name: 'jobId', type: 'uint256', indexed: true, internalType: 'uint256' },
      { name: 'deliveryCid', type: 'string', indexed: false, internalType: 'string' },
      { name: 'ciphertextHash', type: 'bytes32', indexed: false, internalType: 'bytes32' },
      { name: 'confirmDeadline', type: 'uint64', indexed: false, internalType: 'uint64' },
    ],
    anonymous: false,
  },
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

export const evaluatorRegistryAbi = [
  {
    type: 'function',
    name: 'isApproved',
    inputs: [{ name: 'evaluator', type: 'address', internalType: 'address' }],
    outputs: [{ name: '', type: 'bool', internalType: 'bool' }],
    stateMutability: 'view',
  },
] as const
