// Deploys the TEST-ONLY stub escrow + test token to a running Anvil and writes config/addresses.anvil.json.
// Usage: anvil &  then  pnpm --filter @nocap/agents deploy:anvil
// Env: ANVIL_RPC_URL (default http://127.0.0.1:8545), EVALUATORS (comma-separated; default Anvil account 9).
import { writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, getAddress, http, type Address } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { foundry } from 'viem/chains'
import { deployStub } from '../src/stub.js'

const url = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'
const mnemonic = 'test test test test test test test test test test test junk' // Anvil's public default
const deployer = mnemonicToAccount(mnemonic, { addressIndex: 0 })
const evaluators = (process.env.EVALUATORS?.split(',') ?? [mnemonicToAccount(mnemonic, { addressIndex: 9 }).address]).map(
  (a) => getAddress(a) as Address,
)

const client = createPublicClient({ chain: foundry, transport: http(url) })
const wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(url) })
const { escrow, usdc } = await deployStub(wallet, client, evaluators)
const out = { chainId: await client.getChainId(), escrow: getAddress(escrow), usdc: getAddress(usdc) }
writeFileSync(new URL('../../../config/addresses.anvil.json', import.meta.url), JSON.stringify(out, null, 2) + '\n')
console.log('config/addresses.anvil.json', out, 'evaluators', evaluators)
