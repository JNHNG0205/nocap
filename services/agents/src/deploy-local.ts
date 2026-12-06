// Deploys A's MockUSDC, EvaluatorRegistry and Escrow to Anvil from contracts/out, with the same
// constructor arguments as contracts/script/Deploy.s.sol. For tests and Anvil seeding only.
// Build first: cd contracts && forge build.
import { existsSync, readFileSync } from 'node:fs'
import type { Abi, Address, Hex, PublicClient, WalletClient } from 'viem'

const OUT = new URL('../../../contracts/out/', import.meta.url)

export function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const file = new URL(`${name}.sol/${name}.json`, OUT)
  if (!existsSync(file)) throw new Error(`contracts/out/${name}.sol missing: run forge build in contracts/`)
  const a = JSON.parse(readFileSync(file, 'utf8'))
  return { abi: a.abi, bytecode: a.bytecode.object }
}

/** Escrow windows in seconds. Deploy.s.sol defaults, also used on Sepolia (contracts/deployments/README.md). */
export type Windows = { confirm: number; evaluation: number; takeover: number }
export const DEPLOY_DEFAULT_WINDOWS: Windows = { confirm: 600, evaluation: 600, takeover: 600 }

/** Governance is the deployer, like Sepolia's interim governance before the Bloxchain handover. */
export async function deployLocal(
  wallet: WalletClient,
  client: PublicClient,
  evaluators: Address[],
  windows: Windows = DEPLOY_DEFAULT_WINDOWS,
): Promise<{ escrow: Address; usdc: Address; registry: Address }> {
  const deploy = async (name: string, args: unknown[]) => {
    const { abi, bytecode } = artifact(name)
    const hash = await wallet.deployContract({ abi, bytecode, args, account: wallet.account!, chain: wallet.chain })
    const r = await client.waitForTransactionReceipt({ hash })
    if (!r.contractAddress) throw new Error(`${name} deploy failed`)
    return r.contractAddress
  }
  const usdc = await deploy('MockUSDC', [])
  const registry = await deploy('EvaluatorRegistry', [wallet.account!.address, evaluators])
  const escrow = await deploy('Escrow', [usdc, registry, windows.confirm, windows.evaluation, windows.takeover])
  return { escrow, usdc, registry }
}
