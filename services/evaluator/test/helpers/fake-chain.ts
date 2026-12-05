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
import { escrowAbi, JobState, TxFailedError, reasonCid, reasonHash, type ChainClient, type IpfsClient, type Log, type LogFilter, type Receipt, type Signer } from '@nocap/shared'
import type { JobView } from '../../src/types.js'

export type SentTx = { to: Hex | null; fn: 'complete' | 'reject'; jobId: bigint; reasonHash: Hex; from: Hex; ok: boolean }

type ChainJob = {
  buyer: Hex; seller: Hex; evaluator: Hex; amount: bigint; specHash: Hex; buyerEncKey: Hex; deliveryCid: string
  ciphertextHash: Hex; expiry: bigint; confirmDeadline: bigint; evalDeadline: bigint; finalDeadline: bigint; state: number
}

const ZERO = '0x0000000000000000000000000000000000000000' as Hex

/** In-memory ChainClient for one escrow (provisional §5 ABI). */
export class FakeChain implements ChainClient {
  readonly name: 'sepolia' | 'tachi-signet'
  readonly chainId: bigint
  readonly escrow: Hex
  block = 0n
  jobs = new Map<bigint, ChainJob>()
  logs: Log[] = []
  sends: SentTx[] = []
  logQueries: { fromBlock: bigint; toBlock: bigint }[] = []
  /** Runs inside `send` before the state check: lets a test settle the job "concurrently". */
  onSend?: (jobId: bigint) => void
  /** Every send reverts with the job left UnderEvaluation (a persistent revert). */
  revertAll = false
  /** Number of getJob reads. */
  calls = 0
  private nonce = 0

  constructor(opts: { chainId: bigint; escrow: Hex; name?: 'sepolia' | 'tachi-signet'; addressOf?: (s: Signer) => Hex }) {
    this.chainId = opts.chainId
    this.escrow = opts.escrow
    this.name = opts.name ?? 'sepolia'
    if (opts.addressOf) this.addressOf = opts.addressOf
  }

  /** Puts the job on chain in UnderEvaluation and emits EvaluationRequested in a new block. */
  requestEvaluation(j: JobView, blocksToMine = 1n): void {
    this.jobs.set(j.jobId, {
      buyer: '0x00000000000000000000000000000000000000b1', seller: '0x00000000000000000000000000000000000000c1',
      evaluator: j.assignedEvaluator, amount: 1_000_000n, specHash: j.specHash, buyerEncKey: j.buyerEncKey,
      deliveryCid: j.deliveryCid, ciphertextHash: j.ciphertextHash, expiry: 0n, confirmDeadline: 0n,
      evalDeadline: j.evalDeadline, finalDeadline: j.finalDeadline, state: JobState.UnderEvaluation,
    })
    this.block += blocksToMine
    this.logs.push({
      address: this.escrow,
      topics: encodeEventTopics({ abi: escrowAbi, eventName: 'EvaluationRequested', args: { jobId: j.jobId } }) as Hex[],
      data: encodeAbiParameters([{ type: 'uint64' }, { type: 'uint64' }], [j.evalDeadline, j.finalDeadline]),
      blockNumber: this.block,
      txHash: keccak256(toHex(`req-${this.chainId}-${j.jobId}-${this.block}`)),
      logIndex: 0,
    })
  }

  setState(jobId: bigint, state: number): void {
    this.jobs.get(jobId)!.state = state
  }

  async latestBlock() {
    return this.block
  }
  async getLogs(f: LogFilter) {
    this.logQueries.push({ fromBlock: f.fromBlock, toBlock: f.toBlock })
    return this.logs.filter(
      (l) =>
        l.address.toLowerCase() === f.address.toLowerCase() &&
        l.blockNumber >= f.fromBlock &&
        l.blockNumber <= f.toBlock &&
        (!f.topics?.[0] || l.topics[0] === f.topics[0]),
    )
  }
  async call(to: Hex, data: Hex) {
    if (to.toLowerCase() !== this.escrow.toLowerCase()) throw new Error('fake: unknown contract')
    const { functionName, args } = decodeFunctionData({ abi: escrowAbi, data })
    if (functionName !== 'getJob') throw new Error(`fake: ${functionName} is not a view`)
    this.calls++
    const j = this.jobs.get(args[0])
    const empty = { buyer: ZERO, seller: ZERO, evaluator: ZERO, amount: 0n, specHash: ('0x' + '00'.repeat(32)) as Hex,
      buyerEncKey: '0x' as Hex, deliveryCid: '', ciphertextHash: ('0x' + '00'.repeat(32)) as Hex, expiry: 0n,
      confirmDeadline: 0n, evalDeadline: 0n, finalDeadline: 0n, state: 0 }
    return encodeFunctionResult({ abi: escrowAbi, functionName: 'getJob', result: j ?? empty })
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
