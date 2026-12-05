// Deploys the TEST-ONLY stub escrow and test token (stub-escrow/) to Anvil. Run `forge build` in
// stub-escrow first (pnpm --filter @nocap/agents build:stub). Never used on Sepolia or Tachi.
import { readFileSync } from 'node:fs'
import type { Abi, Address, Hex, PublicClient, WalletClient } from 'viem'

const OUT = new URL('../stub-escrow/out/', import.meta.url)

function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const a = JSON.parse(readFileSync(new URL(`${name}.sol/${name}.json`, OUT), 'utf8'))
  return { abi: a.abi, bytecode: a.bytecode.object }
}

export const stubUsdcAbi = artifact('TestUSDC').abi

export type StubWindows = { confirm: number; evaluation: number; final: number }
export const DEMO_WINDOWS: StubWindows = { confirm: 300, evaluation: 300, final: 300 }

export async function deployStub(
  wallet: WalletClient,
  client: PublicClient,
  evaluators: Address[],
  windows: StubWindows = DEMO_WINDOWS,
): Promise<{ escrow: Address; usdc: Address }> {
  const deploy = async (name: string, args: unknown[]) => {
    const { abi, bytecode } = artifact(name)
    const hash = await wallet.deployContract({ abi, bytecode, args, account: wallet.account!, chain: wallet.chain })
    const r = await client.waitForTransactionReceipt({ hash })
    if (!r.contractAddress) throw new Error(`${name} deploy failed`)
    return r.contractAddress
  }
  const usdc = await deploy('TestUSDC', [])
  const escrow = await deploy('StubEscrow', [usdc, evaluators, windows.confirm, windows.evaluation, windows.final])
  return { escrow, usdc }
}
