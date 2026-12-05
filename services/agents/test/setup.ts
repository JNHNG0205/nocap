// Anvil + A's Escrow, MockUSDC and EvaluatorRegistry + one tool context per role, for integration tests.
import { createPublicClient, http, parseUnits, type Account } from 'viem'
import { foundry } from 'viem/chains'
import { memoryIpfs, type ToolContext } from '@nocap/agent-tools'
import { mockUsdcAbi } from '@nocap/shared/escrow'
import { deployLocal } from '../src/deploy-local.js'
import { startAnvil } from './anvil.js'

export const usd = (n: number) => parseUnits(String(n), 6)

export async function setup() {
  const anvil = await startAnvil()
  const evaluator = anvil.account(9)
  const { escrow, usdc } = await deployLocal(anvil.wallet(anvil.account(0)), anvil.client, [evaluator.address])
  const addresses = { chainId: 31337, escrow, usdc }
  const ipfs = memoryIpfs()
  const client = createPublicClient({ chain: foundry, transport: http(anvil.url) })
  const ctx = (a: Account): ToolContext => ({ client, wallet: anvil.wallet(a), addresses, ipfs })
  const mint = async (to: Account, amount: bigint) => {
    const hash = await anvil.wallet(anvil.account(0)).writeContract({ address: usdc, abi: mockUsdcAbi, functionName: 'mint', args: [to.address, amount] })
    await client.waitForTransactionReceipt({ hash })
  }
  const balance = (a: Account) => client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [a.address] })
  return { anvil, addresses, ipfs, client, ctx, mint, balance, evaluator }
}
