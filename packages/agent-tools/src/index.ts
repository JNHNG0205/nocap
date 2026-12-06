// Agent tools (TRD 10). D owns hire/deliver/confirm/request-evaluation/refund; the rest wrap teammates' work.
import { openDelivery, sealDelivery, specHash as computeSpecHash, type JobRef } from './delivery.js'
import { escrowAbi, JobState } from '@nocap/shared/escrow'
import type { Addresses } from '@nocap/shared/addresses'
import {
  BaseError,
  ContractFunctionRevertedError,
  erc20Abi,
  getAbiItem,
  InsufficientFundsError,
  keccak256,
  NonceTooLowError,
  numberToHex,
  pad,
  parseEventLogs,
  toEventSelector,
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
export * from './delivery.js'
export * from './teammates.js'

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
  ciphertextHash: Hex
  expiry: bigint
  confirmDeadline: bigint
  evalDeadline: bigint
  finalDeadline: bigint
  state: JobState
  /** The buyer's X25519 key, from JobFunded (not stored by the escrow). */
  buyerEncKey: Hex
  /** From JobSubmitted (not stored by the escrow); '' before submission. */
  deliveryCid: string
}

type ReadCtx = Pick<ToolContext, 'client' | 'addresses'>

const FUNDED = toEventSelector(getAbiItem({ abi: escrowAbi, name: 'JobFunded' }))
const SUBMITTED = toEventSelector(getAbiItem({ abi: escrowAbi, name: 'JobSubmitted' }))
/** eth_getLogs window. Many providers cap the block range; Tachi's cap is 2,000 too. Halved when refused. */
export const LOG_WINDOW = 2000n

/** How long untilFresh waits out a lagging RPC node: LAG.tries attempts, LAG.delayMs apart. */
export const LAG = { tries: 5, delayMs: 1000 }

/**
 * Public RPCs are load-balanced, so the read after our own transaction can reach a node that hasn't seen it
 * yet (seen on Sepolia: fund was simulated before its approve was visible, ERC20InsufficientAllowance).
 * Runs fn again while it throws an error `retry` accepts or returns a result `ok` rejects, at most LAG.tries
 * times; then throws the last error or returns the last result. A genuine failure still surfaces, a few
 * seconds late.
 */
export async function untilFresh<T>(fn: () => Promise<T>, ok: (v: T) => boolean = () => true, retry: (e: unknown) => boolean = () => true): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      const v = await fn()
      if (ok(v) || i >= LAG.tries) return v
    } catch (e) {
      if (i >= LAG.tries || !retry(e)) throw e
    }
    await new Promise((r) => setTimeout(r, LAG.delayMs))
  }
}

/** What a lagging node rejects a write with before it is broadcast (stale state, nonce or balance): safe to send again. */
export const isStaleRejection = (e: unknown) =>
  e instanceof BaseError && !!e.walk((c) => c instanceof ContractFunctionRevertedError || c instanceof NonceTooLowError || c instanceof InsufficientFundsError)

/**
 * A job's state from the escrow's jobs(id) getter, plus buyerEncKey and deliveryCid, which the escrow
 * keeps only in the JobFunded and JobSubmitted events (TRD 3.3, 3.4; A's handoff). Both reads are
 * pinned to one block so they agree. Job ids start at 1; an unknown id reads as state None.
 * Read again (untilFresh) while it fails or `until` rejects the job, e.g. a step the caller just saw land.
 */
export function readJob(ctx: ReadCtx, jobId: bigint, until?: (job: Job) => boolean): Promise<Job> {
  return untilFresh(() => readJobOnce(ctx, jobId), until)
}

async function readJobOnce(ctx: ReadCtx, jobId: bigint): Promise<Job> {
  const blockNumber = await ctx.client.getBlockNumber({ cacheTime: 0 }) // viem caches it otherwise
  const t = await ctx.client.readContract({ address: ctx.addresses.escrow, abi: escrowAbi, functionName: 'jobs', args: [jobId], blockNumber })
  const [buyer, seller, evaluator, amount, specHash, ciphertextHash, expiry, confirmDeadline, evalDeadline, finalDeadline, state] = t
  const job: Job = {
    buyer, seller, evaluator, amount, specHash, ciphertextHash, expiry, confirmDeadline, evalDeadline, finalDeadline,
    state: state as JobState, buyerEncKey: '0x', deliveryCid: '',
  }
  // Storage says which events exist: every funded job has JobFunded; submit sets confirmDeadline.
  let needFunded = job.state !== JobState.None
  let needSubmitted = job.confirmDeadline !== 0n
  // Scan back from the pinned block in windows; agents mostly read recent jobs, so this is usually one call.
  const from = BigInt(ctx.addresses.deployBlock ?? 0)
  let hi = blockNumber
  let size = LOG_WINDOW
  while ((needFunded || needSubmitted) && hi >= from) {
    const lo = hi - size + 1n > from ? hi - size + 1n : from
    let raw: unknown
    try {
      raw = await ctx.client.request({
        method: 'eth_getLogs',
        params: [{
          address: ctx.addresses.escrow,
          fromBlock: numberToHex(lo),
          toBlock: numberToHex(hi),
          topics: [[FUNDED, SUBMITTED], pad(numberToHex(jobId), { size: 32 })],
        }],
      })
    } catch (e) {
      if (size === 1n) throw e
      size /= 2n
      continue
    }
    for (const log of parseEventLogs({ abi: escrowAbi, logs: raw as Log[] })) {
      if (log.eventName === 'JobFunded') (job.buyerEncKey = log.args.buyerEncKey), (needFunded = false)
      if (log.eventName === 'JobSubmitted') (job.deliveryCid = log.args.deliveryCid), (needSubmitted = false)
    }
    hi = lo - 1n
  }
  if (needFunded || needSubmitted) throw new Error(`job ${jobId}: events not found after block ${from} (wrong deployBlock?)`)
  return job
}

function jobRef(ctx: ToolContext, jobId: bigint): JobRef {
  return { chainId: ctx.addresses.chainId, escrow: ctx.addresses.escrow, jobId }
}

/** Simulate first (clear revert reasons), then send and require a successful receipt. Waits out a lagging node. */
async function send(ctx: ToolContext, functionName: 'fund' | 'submit' | 'confirm' | 'requestEvaluation' | 'claimRefund', args: readonly unknown[]) {
  const hash = await untilFresh(async () => {
    const { request } = await ctx.client.simulateContract({
      address: ctx.addresses.escrow,
      abi: escrowAbi,
      functionName,
      args: args as never,
      account: ctx.wallet.account,
    })
    return ctx.wallet.writeContract(request as never)
  }, undefined, isStaleRejection)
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
 * ephPriv and nonce: they are the dispute reveal (TRD 4.2).
 */
export async function deliver(ctx: ToolContext, input: { jobId: bigint; content: string }) {
  const job = await readJob(ctx, input.jobId, (j) => j.state === JobState.Funded)
  if (job.state !== JobState.Funded) throw new Error(`job ${input.jobId} is not Funded (state ${JobState[job.state]})`)
  if (job.seller.toLowerCase() !== ctx.wallet.account.address.toLowerCase()) throw new Error(`job ${input.jobId}: not the seller`)
  const enc = sealDelivery(input.content, job.buyerEncKey, jobRef(ctx, input.jobId))
  const cid = await ctx.ipfs.add(enc.blob)
  const receipt = await send(ctx, 'submit', [input.jobId, cid, enc.ciphertextHash])
  return { cid, ciphertextHash: enc.ciphertextHash, ephPriv: enc.ephPriv, nonce: enc.nonce, txHash: receipt.transactionHash }
}

/** Fetch, check the on-chain hash, decrypt. Doesn't confirm. */
export async function fetchDelivery(ctx: ToolContext, input: { jobId: bigint; buyerSk: Hex }) {
  const job = await readJob(ctx, input.jobId, (j) => j.deliveryCid !== '')
  if (!job.deliveryCid) throw new Error(`job ${input.jobId} has no delivery`)
  const blob = await ctx.ipfs.get(job.deliveryCid)
  if (keccak256(blob) !== job.ciphertextHash) throw new Error(`job ${input.jobId}: delivery does not match ciphertextHash`)
  return openDelivery(blob, input.buyerSk, jobRef(ctx, input.jobId))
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
