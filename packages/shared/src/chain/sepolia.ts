import { createPublicClient, createWalletClient, defineChain, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { TxFailedError, type ChainClient, type Receipt } from './types.js'

// Used when gas estimation reverts, so the tx is still broadcast and mined as
// 'reverted'; send() then surfaces it as TxFailedError with a real receipt.
const FALLBACK_GAS = 3_000_000n

export function createSepoliaClient(opts: { rpcUrl: string; chainId?: bigint }): ChainClient {
  const chainId = opts.chainId ?? 11155111n
  const chain = defineChain({
    id: Number(chainId),
    name: 'sepolia',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [opts.rpcUrl] } },
  })
  const pub = createPublicClient({ chain, transport: http(opts.rpcUrl) })

  return {
    chainId,
    name: 'sepolia',
    latestBlock: () => pub.getBlockNumber({ cacheTime: 0 }), // viem caches ~4s by default; callers need the real head
    async getLogs(f) {
      const raw = await pub.request({
        method: 'eth_getLogs',
        params: [{
          address: f.address,
          topics: f.topics,
          fromBlock: `0x${f.fromBlock.toString(16)}`,
          toBlock: `0x${f.toBlock.toString(16)}`,
        }],
      })
      return raw
        .map((l) => ({
          address: l.address as Hex,
          topics: l.topics as Hex[],
          data: l.data as Hex,
          blockNumber: BigInt(l.blockNumber as Hex),
          txHash: l.transactionHash as Hex,
          logIndex: Number(l.logIndex),
        }))
        .sort((a, b) => (a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : a.logIndex - b.logIndex))
    },
    async call(to, data) {
      const r = await pub.call({ to, data })
      return r.data ?? '0x'
    },
    async send(to, data, signer) {
      const account = privateKeyToAccount(signer.privateKey)
      const wallet = createWalletClient({ account, chain, transport: http(opts.rpcUrl) })
      const tx = to === null ? { data } : { to, data }
      let gas: bigint
      try {
        gas = await pub.estimateGas({ account, ...tx })
      } catch {
        gas = FALLBACK_GAS
      }
      const hash = await wallet.sendTransaction({ ...tx, gas })
      const r = await pub.waitForTransactionReceipt({ hash })
      const receipt: Receipt = {
        txHash: r.transactionHash,
        status: r.status,
        blockNumber: r.blockNumber,
        ...(r.contractAddress ? { contractAddress: r.contractAddress } : {}),
      }
      if (receipt.status !== 'success') throw new TxFailedError(receipt)
      return receipt
    },
    addressOf: (signer) => privateKeyToAccount(signer.privateKey).address,
    explorerTx: (hash) => `https://sepolia.etherscan.io/tx/${hash}`,
  }
}
