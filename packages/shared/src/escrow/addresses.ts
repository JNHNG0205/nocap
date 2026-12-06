// Reads A's contracts/deployments/<chainId>.json (written by contracts/script/Deploy.s.sol; format in
// contracts/deployments/README.md). Fails loudly, naming the file and field. Node only: uses fs.
import { existsSync, readFileSync } from 'node:fs'
import { isAddress, type Address } from 'viem'

export const CHAIN_IDS = { anvil: 31337, sepolia: 11155111 } as const
export type Chain = keyof typeof CHAIN_IDS
/**
 * deployBlock: event reads start there (A's startBlock); 0 if the file has none.
 * identityRegistry: ERC-8004. Ours on Tachi (<chainId>.json); the official one on Sepolia, recorded in
 * <chainId>-demo.json because we never deploy it (CLAUDE.md, TRD 16 item 2).
 */
export type Addresses = { chainId: number; escrow: Address; usdc: Address; deployBlock?: number; identityRegistry?: Address }

const DEPLOYMENTS_DIR = new URL('../../../../contracts/deployments/', import.meta.url)

export function loadAddresses(chainId: number, dir: URL = DEPLOYMENTS_DIR): Addresses {
  const file = `contracts/deployments/${chainId}.json`
  const url = new URL(`${chainId}.json`, dir)
  if (!existsSync(url)) throw new Error(`${file} not found: deploy with contracts/script/Deploy.s.sol (contracts/deployments/README.md)`)
  const raw = JSON.parse(readFileSync(url, 'utf8'))
  if (raw.chainId !== chainId) throw new Error(`${file}: "chainId" is ${raw.chainId}, expected ${chainId}`)
  for (const field of ['Escrow', 'MockUSDC'] as const) {
    if (!isAddress(raw[field] ?? '')) throw new Error(`${file}: "${field}" is not an address: ${raw[field]}`)
  }
  if (raw.startBlock != null && !Number.isInteger(raw.startBlock)) throw new Error(`${file}: "startBlock" must be an integer`)
  const demoUrl = new URL(`${chainId}-demo.json`, dir)
  const identityRegistry = raw.IdentityRegistry ?? (existsSync(demoUrl) ? JSON.parse(readFileSync(demoUrl, 'utf8')).identityRegistry : undefined)
  if (identityRegistry != null && !isAddress(identityRegistry)) throw new Error(`${file}: ERC-8004 identity registry is not an address: ${identityRegistry}`)
  return {
    chainId,
    escrow: raw.Escrow,
    usdc: raw.MockUSDC,
    ...(raw.startBlock != null ? { deployBlock: raw.startBlock } : {}),
    ...(identityRegistry ? { identityRegistry } : {}),
  }
}
