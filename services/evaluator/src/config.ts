import { execSync } from 'node:child_process'
import type { Hex } from 'viem'

export type ChainConfig = {
  name: 'sepolia' | 'tachi-signet'
  rpcUrl: string
  escrow: Hex
  startBlock: bigint
  marginSec: bigint
}

export type EvaluatorConfig = {
  chains: ChainConfig[]
  mainKey: Hex
  backupKey: Hex
  anthropicApiKey: string | undefined
  openRouterApiKey: string | undefined
  model: string
  ipfsApiUrl: string | undefined
  pinataJwt: string | undefined
  ipfsGatewayUrl: string | undefined
  port: number
  dbPath: string
  /** `git:<commit>`, goes into reason.code (§3.4). */
  codeRef: string
}

type Env = Record<string, string | undefined>

const need = (env: Env, k: string): string => {
  const v = env[k]
  if (!v) throw new Error(`${k} is required`)
  return v
}
const key = (env: Env, k: string): Hex => {
  const v = need(env, k)
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${k} must be a 32-byte 0x-hex private key`)
  return v as Hex
}
const addr = (env: Env, k: string): Hex => {
  const v = need(env, k)
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${k} must be a 20-byte 0x-hex address`)
  return v as Hex
}
const uint = (env: Env, k: string, def?: string): bigint => {
  const v = env[k] || def
  if (v === undefined || !/^\d+$/.test(v)) throw new Error(`${k} must be a non-negative integer`)
  return BigInt(v)
}

/** §8.9. */
export function loadConfig(env: Env): EvaluatorConfig {
  const mainKey = key(env, 'EVALUATOR_MAIN_KEY')
  const backupKey = key(env, 'EVALUATOR_BACKUP_KEY')
  if (mainKey.toLowerCase() === backupKey.toLowerCase())
    throw new Error('EVALUATOR_MAIN_KEY and EVALUATOR_BACKUP_KEY must differ')

  const chains: ChainConfig[] = []
  if (env.SEPOLIA_ESCROW)
    chains.push({
      name: 'sepolia',
      rpcUrl: need(env, 'SEPOLIA_RPC_URL'),
      escrow: addr(env, 'SEPOLIA_ESCROW'),
      startBlock: uint(env, 'SEPOLIA_START_BLOCK'),
      marginSec: uint(env, 'MARGIN_SEC_SEPOLIA', '60'),
    })
  if (env.TACHI_ESCROW)
    chains.push({
      name: 'tachi-signet',
      rpcUrl: env.TACHI_RPC_URL || 'https://rpc-signet.tachibtc.com',
      escrow: addr(env, 'TACHI_ESCROW'),
      startBlock: uint(env, 'TACHI_START_HEIGHT'),
      marginSec: uint(env, 'MARGIN_SEC_TACHI', '180'),
    })

  const commit = env.GIT_COMMIT || execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim()
  return {
    chains,
    mainKey,
    backupKey,
    anthropicApiKey: env.ANTHROPIC_API_KEY || undefined,
    openRouterApiKey: env.OPENROUTER_API_KEY || undefined,
    // OpenRouter, when its key is set, wins over Anthropic; the default model follows the provider.
    model: env.EVALUATOR_MODEL || (env.OPENROUTER_API_KEY ? 'mistralai/mistral-small-3.2-24b-instruct' : 'claude-haiku-5-5'),
    ipfsApiUrl: env.IPFS_API_URL || undefined,
    pinataJwt: env.PINATA_JWT_SECRET || undefined,
    ipfsGatewayUrl: env.IPFS_GATEWAY_URL || env.PINATA_GATEWAY_URL || undefined,
    port: Number(uint(env, 'EVALUATOR_PORT', '8787')),
    dbPath: env.EVALUATOR_DB || './evaluator.sqlite',
    codeRef: `git:${commit}`,
  }
}
