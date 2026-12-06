import type { Hex } from 'viem'

export interface LogFilter { address: Hex; topics?: (Hex | null)[]; fromBlock: bigint; toBlock: bigint }
export interface Log { address: Hex; topics: Hex[]; data: Hex; blockNumber: bigint; txHash: Hex; logIndex: number }
export interface Receipt { txHash: Hex; status: 'success' | 'reverted'; blockNumber: bigint; contractAddress?: Hex }
/** One secp256k1 key; the client derives the address per chain. */
export interface Signer { privateKey: Hex }

export class TxFailedError extends Error {
  receipt: Receipt
  constructor(receipt: Receipt) {
    super(`transaction ${receipt.txHash} ${receipt.status}`)
    this.name = 'TxFailedError'
    this.receipt = receipt
  }
}

export interface ChainClient {
  readonly chainId: bigint
  readonly name: 'sepolia' | 'tachi-signet'
  latestBlock(): Promise<bigint>
  getLogs(f: LogFilter): Promise<Log[]>
  call(to: Hex, data: Hex): Promise<Hex>
  /** to=null deploys. Throws TxFailedError unless status is success. */
  send(to: Hex | null, data: Hex, signer: Signer): Promise<Receipt>
  addressOf(signer: Signer): Hex
  explorerTx(hash: Hex): string
}
