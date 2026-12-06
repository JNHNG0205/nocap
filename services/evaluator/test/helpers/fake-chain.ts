import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  keccak256,
  toHex,
  type Hex,
} from 'viem'
import { privateKeyToAddress } from 'viem/accounts'
import { escrowAbi, evaluatorRegistryAbi, JobState, TxFailedError, reasonCid, reasonHash, type ChainClient, type IpfsClient, type Log, type LogFilter, type Receipt, type Signer } from '@nocap/shared'
import type { JobView } from '../../src/types.js'
import { CONFIRMATIONS } from '../../src/watcher.js'

export type SentTx = { to: Hex | null; fn: 'complete' | 'reject'; jobId: bigint; reasonHash: Hex; from: Hex; ok: boolean }

/** Escrow.sol `Job` storage: buyerEncKey and deliveryCid live only in the JobFunded/JobSubmitted logs. */
type ChainJob = {
  buyer: Hex; seller: Hex; evaluator: Hex; amount: bigint; specHash: Hex
  ciphertextHash: Hex; expiry: bigint; confirmDeadline: bigint; evalDeadline: bigint; finalDeadline: bigint; state: number
}

const ZERO = '0x0000000000000000000000000000000000000000' as Hex

export const REGISTRY = '0x00000000000000000000000000000000000e0e0e' as Hex

/** In-memory ChainClient for one role-A Escrow and its EvaluatorRegistry. */
export class FakeChain implements ChainClient {
  readonly name: 'sepolia' | 'tachi-signet'
  readonly chainId: bigint
  readonly escrow: Hex
  /** Last block with an event or tx. */
  block = 0n
  /** Empty blocks mined on top of `block`: latestBlock() = block + this. By default every event is already confirmed. */
  emptyBlocksOnTop = CONFIRMATIONS
  jobs = new Map<bigint, ChainJob>()
  logs: Log[] = []
  sends: SentTx[] = []
  logQueries: { fromBlock: bigint; toBlock: bigint; topics?: (Hex | null)[] }[] = []
  /** EvaluatorRegistry.isApproved; null approves everyone. */
  approved: Set<Hex> | null = null
  /** Runs inside `send` before the state check: lets a test settle the job "concurrently". */
  onSend?: (jobId: bigint) => void
  /** Every send reverts with the job left UnderEvaluation (a persistent revert). */
  revertAll = false
  /** Number of jobs() reads. */
  calls = 0
  private nonce = 0

  constructor(opts: { chainId: bigint; escrow: Hex; name?: 'sepolia' | 'tachi-signet'; addressOf?: (s: Signer) => Hex }) {
    this.chainId = opts.chainId
    this.escrow = opts.escrow
    this.name = opts.name ?? 'sepolia'
    if (opts.addressOf) this.addressOf = opts.addressOf
  }

  /** Emits JobFunded (`blocksToMine` blocks ahead); `submit` and `requestEvaluation` follow. */
  fund(j: JobView, blocksToMine = 1n): void {
    const buyer = '0x00000000000000000000000000000000000000b1' as Hex
    const seller = '0x00000000000000000000000000000000000000c1' as Hex
    this.jobs.set(j.jobId, {
      buyer, seller, evaluator: j.assignedEvaluator, amount: 1_000_000n, specHash: j.specHash,
      ciphertextHash: ('0x' + '00'.repeat(32)) as Hex, expiry: 0n, confirmDeadline: 0n, evalDeadline: 0n, finalDeadline: 0n,
      state: JobState.Funded,
    })
    this.emit(blocksToMine, 'fund', encodeEventTopics({ abi: escrowAbi, eventName: 'JobFunded', args: { jobId: j.jobId, buyer, seller } }) as Hex[],
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint64' }, { type: 'bytes32' }, { type: 'bytes' }],
        [j.assignedEvaluator, 1_000_000n, 0n, j.specHash, j.buyerEncKey]))
  }

  /** Emits JobSubmitted; `ciphertextHash` overrides what the log says (the stored one stays j.ciphertextHash). */
  submit(j: JobView, blocksToMine = 0n, logCiphertextHash = j.ciphertextHash): void {
    const c = this.jobs.get(j.jobId)!
    c.ciphertextHash = j.ciphertextHash
    c.state = JobState.Submitted
    this.emit(blocksToMine, 'submit', encodeEventTopics({ abi: escrowAbi, eventName: 'JobSubmitted', args: { jobId: j.jobId } }) as Hex[],
      encodeAbiParameters([{ type: 'string' }, { type: 'bytes32' }, { type: 'uint64' }], [j.deliveryCid, logCiphertextHash, 0n]))
  }

  /** Puts the job in UnderEvaluation: fund + submit (if not done yet) and EvaluationRequested, in one new block by default. */
  requestEvaluation(j: JobView, blocksToMine = 1n): void {
    if (!this.jobs.has(j.jobId)) {
      this.fund(j, blocksToMine)
      this.submit(j)
      blocksToMine = 0n
    }
    const c = this.jobs.get(j.jobId)!
    Object.assign(c, { evalDeadline: j.evalDeadline, finalDeadline: j.finalDeadline, state: JobState.UnderEvaluation })
    this.emit(blocksToMine, 'req', encodeEventTopics({ abi: escrowAbi, eventName: 'EvaluationRequested', args: { jobId: j.jobId } }) as Hex[],
      encodeAbiParameters([{ type: 'uint64' }, { type: 'uint64' }], [j.evalDeadline, j.finalDeadline]))
  }

  private emit(blocksToMine: bigint, tag: string, topics: Hex[], data: Hex): void {
    this.block += blocksToMine
    this.logs.push({
      address: this.escrow, topics, data, blockNumber: this.block,
      txHash: keccak256(toHex(`${tag}-${this.chainId}-${topics[1]}-${this.block}`)),
      logIndex: this.logs.filter((l) => l.blockNumber === this.block).length,
    })
  }

  setState(jobId: bigint, state: number): void {
    this.jobs.get(jobId)!.state = state
  }

  async latestBlock() {
    return this.block + this.emptyBlocksOnTop
  }
  async getLogs(f: LogFilter) {
    this.logQueries.push({ fromBlock: f.fromBlock, toBlock: f.toBlock, topics: f.topics })
    return this.logs.filter(
      (l) =>
        l.address.toLowerCase() === f.address.toLowerCase() &&
        l.blockNumber >= f.fromBlock &&
        l.blockNumber <= f.toBlock &&
        (f.topics ?? []).every((t, i) => !t || l.topics[i] === t),
    )
  }
  async call(to: Hex, data: Hex) {
    if (to.toLowerCase() === REGISTRY) {
      const { args } = decodeFunctionData({ abi: evaluatorRegistryAbi, data })
      const ok = this.approved === null || this.approved.has(args[0].toLowerCase() as Hex)
      return encodeFunctionResult({ abi: evaluatorRegistryAbi, functionName: 'isApproved', result: ok })
    }
    if (to.toLowerCase() !== this.escrow.toLowerCase()) throw new Error('fake: unknown contract')
    const { functionName, args } = decodeFunctionData({ abi: escrowAbi, data })
    if (functionName === 'registry') return encodeFunctionResult({ abi: escrowAbi, functionName, result: REGISTRY })
    if (functionName !== 'jobs') throw new Error(`fake: ${functionName} is not a view`)
    this.calls++
    const j = this.jobs.get(args[0])
    const z = ('0x' + '00'.repeat(32)) as Hex
    const r = j ?? { buyer: ZERO, seller: ZERO, evaluator: ZERO, amount: 0n, specHash: z, ciphertextHash: z, expiry: 0n,
      confirmDeadline: 0n, evalDeadline: 0n, finalDeadline: 0n, state: 0 }
    return encodeFunctionResult({ abi: escrowAbi, functionName: 'jobs', result: [r.buyer, r.seller, r.evaluator, r.amount,
      r.specHash, r.ciphertextHash, r.expiry, r.confirmDeadline, r.evalDeadline, r.finalDeadline, r.state] })
  }
  async send(to: Hex | null, data: Hex, signer: Signer): Promise<Receipt> {
    const { functionName, args } = decodeFunctionData({ abi: escrowAbi, data })
    if (functionName !== 'complete' && functionName !== 'reject') throw new Error(`fake: unexpected ${functionName}`)
    const [jobId, reasonHash] = args
    this.onSend?.(jobId)
    const j = this.jobs.get(jobId)
    const ok = !!j && j.state === JobState.UnderEvaluation && !this.revertAll
    this.block += 1n
    const receipt: Receipt = { txHash: keccak256(toHex(`tx-${this.chainId}-${this.nonce++}`)), status: ok ? 'success' : 'reverted', blockNumber: this.block }
    this.sends.push({ to, fn: functionName, jobId, reasonHash, from: this.addressOf(signer), ok })
    if (!ok) throw new TxFailedError(receipt)
    j.state = functionName === 'complete' ? JobState.Completed : JobState.Rejected
    return receipt
  }
  addressOf(s: Signer): Hex {
    return privateKeyToAddress(s.privateKey).toLowerCase() as Hex
  }
  explorerTx(hash: Hex) {
    return `fake://${hash}`
  }
}

/** Content-addressed raw-block store. `get` can be made to fail (pending) or return other bytes (bad). */
export class FakeIpfs implements IpfsClient {
  blobs = new Map<string, Uint8Array>()
  getMode: 'ok' | 'down' | 'wrong' = 'ok'
  /** If set, putRaw returns this instead of the true CID. */
  lieCid?: string
  async putRaw(bytes: Uint8Array) {
    const cid = reasonCid(reasonHash(bytes))
    this.blobs.set(cid, bytes)
    return this.lieCid ?? cid
  }
  async get(cid: string) {
    if (this.getMode === 'down') throw new Error('gateway timeout')
    if (this.getMode === 'wrong') return new TextEncoder().encode('not the ciphertext')
    const b = this.blobs.get(cid)
    if (!b) throw new Error('not found')
    return b
  }
}
