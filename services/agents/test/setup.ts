// Anvil + stub escrow + one tool context per role, for integration tests.
import { createPublicClient, http, parseUnits, type Account } from 'viem'
import { foundry } from 'viem/chains'
import { memoryIpfs, type ToolContext } from '@nocap/agent-tools'
import { deployStub, stubUsdcAbi, type StubWindows } from '../src/stub.js'
import { startAnvil } from './anvil.js'

export const usd = (n: number) => parseUnits(String(n), 6)

export async function setup(windows?: StubWindows) {
  const anvil = await startAnvil()
  const evaluator = anvil.account(9)
  const { escrow, usdc } = await deployStub(anvil.wallet(anvil.account(0)), anvil.client, [evaluator.address], windows)
  const addresses = { chainId: 31337, escrow, usdc }
  const ipfs = memoryIpfs()
  const client = createPublicClient({ chain: foundry, transport: http(anvil.url) })
  const ctx = (a: Account): ToolContext => ({ client, wallet: anvil.wallet(a), addresses, ipfs })
  const mint = async (to: Account, amount: bigint) => {
    const hash = await anvil.wallet(anvil.account(0)).writeContract({ address: usdc, abi: stubUsdcAbi, functionName: 'mint', args: [to.address, amount] })
    await client.waitForTransactionReceipt({ hash })
  }
  const balance = (a: Account) =>
    client.readContract({ address: usdc, abi: stubUsdcAbi, functionName: 'balanceOf', args: [a.address] }) as Promise<bigint>
  return { anvil, addresses, ipfs, client, ctx, mint, balance, evaluator }
}
