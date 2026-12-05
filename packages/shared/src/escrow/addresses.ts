// Reads config/addresses.<chain>.json (format in docs/handoff-D.md). Node only: uses fs.
import { readFileSync } from 'node:fs'
import { isAddress, type Address } from 'viem'

export type Chain = 'anvil' | 'sepolia' | 'tachi-signet'
export type Addresses = { chainId: number; escrow: Address; usdc: Address }

const CONFIG_DIR = new URL('../../../../config/', import.meta.url)

export function loadAddresses(chain: Chain, configDir: URL = CONFIG_DIR): Addresses {
  const file = `config/addresses.${chain}.json`
  const raw = JSON.parse(readFileSync(new URL(`addresses.${chain}.json`, configDir), 'utf8'))
  for (const field of ['chainId', 'escrow', 'usdc'] as const) {
    if (raw[field] == null) throw new Error(`${file}: "${field}" is null; it is set when the contracts are deployed`)
  }
  if (!Number.isInteger(raw.chainId)) throw new Error(`${file}: "chainId" must be an integer`)
  for (const field of ['escrow', 'usdc'] as const) {
    if (!isAddress(raw[field])) throw new Error(`${file}: "${field}" is not an address: ${raw[field]}`)
  }
  return { chainId: raw.chainId, escrow: raw.escrow, usdc: raw.usdc }
}
