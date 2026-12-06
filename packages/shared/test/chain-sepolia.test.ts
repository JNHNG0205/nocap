import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { privateKeyToAddress } from 'viem/accounts'
import { createSepoliaClient, TxFailedError, type ChainClient, type Hex } from '../src/index.js'
import { startAnvil } from './helpers/anvil.js'

const KEY: Hex = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const signer = { privateKey: KEY }
// init code returning runtime `PUSH1 0 PUSH1 0 REVERT`
const REVERTER: Hex = '0x6460006000fd6000526005601bf3'
// init code returning runtime `PUSH1 0 PUSH1 0 LOG0 STOP` (emits an empty log on any call)
const LOGGER: Hex = '0x6560006000a0006000526006601af3'

let anvil: Awaited<ReturnType<typeof startAnvil>>
let client: ChainClient

beforeAll(async () => {
  anvil = await startAnvil()
  client = createSepoliaClient({ rpcUrl: anvil.url, chainId: 31337n })
}, 30_000)
afterAll(async () => { await anvil?.stop() })

describe('sepolia ChainClient', () => {
  it('deploys with to=null and returns contractAddress', async () => {
    const r = await client.send(null, LOGGER, signer)
    expect(r.status).toBe('success')
    expect(r.contractAddress).toMatch(/^0x[0-9a-f]{40}$/i)
  })

  it('throws TxFailedError with a reverted receipt', async () => {
    const dep = await client.send(null, REVERTER, signer)
    const err = await client.send(dep.contractAddress!, '0x', signer).catch((e) => e)
    expect(err).toBeInstanceOf(TxFailedError)
    expect(err.receipt.status).toBe('reverted')
  })

  it('getLogs sorted by (blockNumber, logIndex) with txHash', async () => {
    const dep = await client.send(null, LOGGER, signer)
    const c = dep.contractAddress!
    const sent = [await client.send(c, '0x', signer), await client.send(c, '0x', signer), await client.send(c, '0x', signer)]
    const logs = await client.getLogs({ address: c, fromBlock: 0n, toBlock: await client.latestBlock() })
    expect(logs.map((l) => l.txHash)).toEqual(sent.map((s) => s.txHash))
    for (let i = 1; i < logs.length; i++) {
      const a = logs[i - 1], b = logs[i]
      expect(a.blockNumber < b.blockNumber || (a.blockNumber === b.blockNumber && a.logIndex < b.logIndex)).toBe(true)
    }
  })

  it('addressOf matches viem', () => {
    expect(client.addressOf(signer)).toBe(privateKeyToAddress(KEY))
  })

  it('explorerTx', () => {
    expect(client.explorerTx('0xab')).toBe('https://sepolia.etherscan.io/tx/0xab')
  })
})
