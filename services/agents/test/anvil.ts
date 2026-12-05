// Starts a throwaway Anvil for one test file. Uses ~/.foundry/bin/anvil if it isn't on PATH.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createPublicClient, createTestClient, createWalletClient, http, type Account } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { foundry } from 'viem/chains'

const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk'

function anvilBin(): string {
  const local = join(homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'anvil.exe' : 'anvil')
  return existsSync(local) ? local : 'anvil'
}

export async function startAnvil() {
  const port = 20000 + Math.floor(Math.random() * 20000)
  const proc: ChildProcess = spawn(anvilBin(), ['--port', String(port), '--silent'], { stdio: 'ignore' })
  const url = `http://127.0.0.1:${port}`
  const client = createPublicClient({ chain: foundry, transport: http(url) })
  for (let i = 0; ; i++) {
    try {
      await client.getChainId()
      break
    } catch {
      if (i > 100) throw new Error('anvil did not start')
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  const account = (i: number): Account => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: i })
  const wallet = (a: Account) => createWalletClient({ account: a, chain: foundry, transport: http(url) })
  const testClient = createTestClient({ mode: 'anvil', chain: foundry, transport: http(url) })
  /** Move chain time forward and mine a block. */
  const warp = async (seconds: number) => {
    await testClient.increaseTime({ seconds })
    await testClient.mine({ blocks: 1 })
  }
  return { url, client, account, wallet, testClient, warp, stop: () => proc.kill() }
}
