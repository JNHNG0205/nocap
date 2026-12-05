// Agent tools (TRD 10). D owns hire/deliver/confirm/request-evaluation/refund; the rest wrap teammates' work.
import {
  computeSpecHash,
  decryptDelivery,
  encryptDelivery,
  type JobRef,
} from '@nocap/shared/delivery'
import { escrowAbi, JobState } from '@nocap/shared/escrow'
import type { Addresses } from '@nocap/shared/addresses'
import {
  decodeFunctionData,
  erc20Abi,
  keccak256,
  numberToHex,
  pad,
  parseEventLogs,
  zeroAddress,
  zeroHash,
  type Log,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem'
import type { Ipfs } from './ipfs.js'

export { fsIpfs, memoryIpfs, pinataIpfs, type Ipfs, type PinataOptions } from './ipfs.js'

export type ToolContext = {
  client: PublicClient
  wallet: WalletClient<Transport, Chain, Account>
  addresses: Addresses
  ipfs: Ipfs
}

export type Job = {
  buyer: Address
  seller: Address
  evaluator: Address
  amount: bigint
  specHash: Hex
  deliveryCid: string
  ciphertextHash: Hex
  expiry: bigint
  confirmDeadline: bigint
  evalDeadline: bigint
  finalDeadline: bigint
  state: JobState
  /** Transaction that funded the job; buyerEncKey is read from its calldata. */
  fundTx: Hex
}

type ReadCtx = Pick<ToolContext, 'client' | 'addresses'>

/**
 * Rebuilds a job from its TRD 3.4 events (one eth_getLogs filtered on the indexed jobId).
 * Doesn't use a getJob view: that's a pending request to A (docs/handoff-D.md).
 */
export async function readJob(ctx: ReadCtx, jobId: bigint): Promise<Job> {
  const raw = await ctx.client.request({
    method: 'eth_getLogs',
    params: [{
      address: ctx.addresses.escrow,
      fromBlock: numberToHex(ctx.addresses.deployBlock ?? 0),
      toBlock: 'latest',
      topics: [null, pad(numberToHex(jobId), { size: 32 })],
    }],
  })
  const job: Job = {
    buyer: zeroAddress, seller: zeroAddress, evaluator: zeroAddress, amount: 0n, specHash: zeroHash,
    deliveryCid: '', ciphertextHash: zeroHash, expiry: 0n, confirmDeadline: 0n, evalDeadline: 0n, finalDeadline: 0n,
    state: JobState.None, fundTx: zeroHash,
  }
  for (const log of parseEventLogs({ abi: escrowAbi, logs: raw as unknown as Log[] })) {
    switch (log.eventName) {
      case 'JobFunded':
        Object.assign(job, { buyer: log.args.buyer, seller: log.args.seller, evaluator: log.args.evaluator, amount: log.args.amount,
          expiry: log.args.expiry, specHash: log.args.specHash, state: JobState.Funded, fundTx: log.transactionHash })
        break
      case 'JobSubmitted':
        Object.assign(job, { deliveryCid: log.args.deliveryCid, ciphertextHash: log.args.ciphertextHash,
          confirmDeadline: log.args.confirmDeadline, state: JobState.Submitted })
        break
      case 'EvaluationRequested':
        Object.assign(job, { evalDeadline: log.args.evalDeadline, finalDeadline: log.args.finalDeadline, state: JobState.UnderEvaluation })
        break
      case 'JobCompleted':
        job.state = JobState.Completed
        break
      case 'JobRejected':
        job.state = JobState.Rejected
        break
      case 'JobRefunded':
        job.state = JobState.Refunded
        break
    }
  }
  return job
}

/**
 * The buyer's X25519 key from the fund() calldata (JobFunded doesn't carry it, TRD 3.4).
 * Only works when the buyer called fund() directly, not through a contract.
 */
export async function readBuyerEncKey(ctx: ReadCtx, job: Job): Promise<Hex> {
  const tx = await ctx.client.getTransaction({ hash: job.fundTx })
  if (tx.to?.toLowerCase() !== ctx.addresses.escrow.toLowerCase()) throw new Error('buyerEncKey unavailable: fund() was not called directly on the escrow')
  const { functionName, args } = decodeFunctionData({ abi: escrowAbi, data: tx.input })
  if (functionName !== 'fund') throw new Error('buyerEncKey unavailable: funding tx is not fund()')
  return args[4]
}

function jobRef(ctx: ToolContext, jobId: bigint): JobRef {
  return { chainId: ctx.addresses.chainId, escrow: ctx.addresses.escrow, jobId }
}

/** Simulate first (clear revert reasons), then send and require a successful receipt. */
async function send(ctx: ToolContext, functionName: 'fund' | 'submit' | 'confirm' | 'requestEvaluation' | 'claimRefund', args: readonly unknown[]) {
  const { request } = await ctx.client.simulateContract({
    address: ctx.addresses.escrow,
    abi: escrowAbi,
    functionName,
    args: args as never,
    account: ctx.wallet.account,
  })
  const hash = await ctx.wallet.writeContract(request as never)
  const receipt = await ctx.client.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`)
  return receipt
}

export type HireInput = {
  seller: Address
  request: string
  /** The seller's exact `agent-context` record string, as read from ENS (TRD 3.2). */
  agentContext: string
  amount: bigint
  /** The buyer's X25519 public key (TRD 4.1). */
  buyerEncPk: Hex
  /** Seconds until the submission deadline. */
  expirySeconds?: number
  /** Seller endpoint; if set, the request plaintext is POSTed to `${endpoint}/jobs/:jobId/request`. */
  endpoint?: string
}

/** hire_agent: approve USDC and call fund (TRD 10, 3.3). */
export async function hireAgent(ctx: ToolContext, input: HireInput) {
  const me = ctx.wallet.account.address
  const allowance = await ctx.client.readContract({
    address: ctx.addresses.usdc,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [me, ctx.addresses.escrow],
  })
  if (allowance < input.amount) {
    const hash = await ctx.wallet.writeContract({
      address: ctx.addresses.usdc,
      abi: erc20Abi,
      functionName: 'approve',
      args: [ctx.addresses.escrow, input.amount],
    })
    const r = await ctx.client.waitForTransactionReceipt({ hash })
    if (r.status !== 'success') throw new Error(`approve reverted: ${hash}`)
  }
  const now = (await ctx.client.getBlock()).timestamp
  const expiry = now + BigInt(input.expirySeconds ?? 600)
  const specHash = computeSpecHash(input.request, input.agentContext)
  const receipt = await send(ctx, 'fund', [input.seller, input.amount, expiry, specHash, input.buyerEncPk])
  const [funded] = parseEventLogs({ abi: escrowAbi, eventName: 'JobFunded', logs: receipt.logs })
  if (!funded) throw new Error('fund: no JobFunded event')
  const jobId = funded.args.jobId
  const sellerResponse = input.endpoint ? await postJobRequest(input.endpoint, jobId, input.request) : undefined
  return { jobId, specHash, txHash: receipt.transactionHash, sellerResponse }
}

/** Sends the request plaintext to the seller (POST /jobs/:jobId/request); the seller checks it against specHash. */
export async function postJobRequest(endpoint: string, jobId: bigint, request: string): Promise<unknown> {
  const res = await fetch(`${endpoint}/jobs/${jobId}/request`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`seller refused job ${jobId}: ${res.status} ${JSON.stringify(body)}`)
  return body
}

/**
 * deliver: encrypt to the buyer's key, upload, call submit (TRD 4.1). Store the returned
 * ephSk and nonce: they are the dispute reveal (TRD 4.2).
 */
export async function deliver(ctx: ToolContext, input: { jobId: bigint; content: string }) {
  const job = await readJob(ctx, input.jobId)
  if (job.state !== JobState.Funded) throw new Error(`job ${input.jobId} is not Funded (state ${JobState[job.state]})`)
  if (job.seller.toLowerCase() !== ctx.wallet.account.address.toLowerCase()) throw new Error(`job ${input.jobId}: not the seller`)
  const enc = encryptDelivery(input.content, await readBuyerEncKey(ctx, job), jobRef(ctx, input.jobId))
  const cid = await ctx.ipfs.add(enc.blob)
  const receipt = await send(ctx, 'submit', [input.jobId, cid, enc.ciphertextHash])
  return { cid, ciphertextHash: enc.ciphertextHash, ephSk: enc.ephSk, nonce: enc.nonce, txHash: receipt.transactionHash }
}

/** Fetch, check the on-chain hash, decrypt. Doesn't confirm. */
export async function fetchDelivery(ctx: ToolContext, input: { jobId: bigint; buyerSk: Hex }) {
  const job = await readJob(ctx, input.jobId)
  if (!job.deliveryCid) throw new Error(`job ${input.jobId} has no delivery`)
  const blob = await ctx.ipfs.get(job.deliveryCid)
  if (keccak256(blob) !== job.ciphertextHash) throw new Error(`job ${input.jobId}: delivery does not match ciphertextHash`)
  return decryptDelivery(blob, input.buyerSk, jobRef(ctx, input.jobId))
}

/** confirm_delivery: decrypt, check, call confirm (TRD 10). */
export async function confirmDelivery(ctx: ToolContext, input: { jobId: bigint; buyerSk: Hex }) {
  const content = await fetchDelivery(ctx, input)
  const receipt = await send(ctx, 'confirm', [input.jobId])
  return { content, txHash: receipt.transactionHash }
}

/** request_evaluation: the seller asks for evaluation when the buyer doesn't confirm (TRD 3.3). */
export async function requestEvaluation(ctx: ToolContext, input: { jobId: bigint }) {
  const receipt = await send(ctx, 'requestEvaluation', [input.jobId])
  return { txHash: receipt.transactionHash }
}

/** claim_refund: anyone may call; funds always go to the buyer (TRD 3.3). */
export async function claimRefund(ctx: ToolContext, input: { jobId: bigint }) {
  const receipt = await send(ctx, 'claimRefund', [input.jobId])
  return { txHash: receipt.transactionHash }
}

// --- Wrappers over teammates' work (TRD 10) ---

/** TODO(E): ERC-8004 identity + ENS subname and records + encryption key. Wraps E's ENS setup. */
export async function registerAgent(_input: unknown): Promise<never> {
  throw new Error('register_agent: not wired yet. Owner: E (ENS, packages/shared/src/ens) and A (ERC-8004).')
}

/** TODO(E): discovery by agent-context capability tags across subnames (TRD 7.3). */
export async function discoverAgents(_input: unknown): Promise<never> {
  throw new Error('discover_agents: not wired yet. Owner: E (ENS discovery).')
}

/** TODO(B): runs the auditor, publishes the statement and ENS audit records (TRD 6). */
export async function auditRevenue(_input: unknown): Promise<never> {
  throw new Error('audit_revenue: not wired yet. Owner: B (services/auditor).')
}

/** TODO(B): recomputes a published statement and reports whether it matches (TRD 6.8). */
export async function rerunAudit(_input: unknown): Promise<never> {
  throw new Error('rerun_audit: not wired yet. Owner: B (services/auditor).')
}
