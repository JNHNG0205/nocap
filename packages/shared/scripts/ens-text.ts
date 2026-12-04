// Day-1 ENS check: write and read one agent's text records on Sepolia (ENSv2).
//
//   pnpm --filter @nocap/shared ens check
//   pnpm --filter @nocap/shared ens read  weatherbot.nocap.eth [key ...]
//   pnpm --filter @nocap/shared ens write weatherbot.nocap.eth key=value [key=value ...]
//
// Env: SEPOLIA_RPC_URL (recommended; public RPCs are flaky), PRIVATE_KEY (optional).
// `write` prints the unsigned tx; it only broadcasts when PRIVATE_KEY is set.
import { createPublicClient, createWalletClient, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { normalize } from 'viem/ens'
import { sepolia } from 'viem/chains'
import { AGENT_TEXT_KEYS, AUDIT_TEXT_KEYS, ENSV2_SEPOLIA, buildSetTextTx, readTextRecords } from '../src/ens/index.js'

const transport = http(process.env.SEPOLIA_RPC_URL, { timeout: 30_000, retryCount: 3 })
const client = createPublicClient({ chain: sepolia, transport })
const [cmd, name, ...rest] = process.argv.slice(2)

async function main() {
  if (cmd === 'check') {
    for (const [label, address] of Object.entries(ENSV2_SEPOLIA)) {
      const code = await client.getCode({ address })
      console.log(label.padEnd(26), address, code && code !== '0x' ? `${(code.length - 2) / 2} bytes` : 'NO CODE')
    }
    return
  }
  if (!name) throw new Error('usage: ens <check|read|write> <name> ...')

  if (cmd === 'read') {
    const keys = rest.length ? rest : [...Object.values(AGENT_TEXT_KEYS), ...Object.values(AUDIT_TEXT_KEYS)]
    console.log('resolver', await client.getEnsResolver({ name: normalize(name) }))
    console.table(await readTextRecords(client, name, keys))
    return
  }

  if (cmd === 'write') {
    const records = Object.fromEntries(
      rest.map((kv) => {
        const i = kv.indexOf('=')
        if (i < 1) throw new Error(`expected key=value, got "${kv}"`)
        return [kv.slice(0, i), kv.slice(i + 1)]
      }),
    )
    const resolver = (process.env.RESOLVER as Hex | undefined) ?? (await client.getEnsResolver({ name: normalize(name) }))
    if (!resolver || /^0x0{40}$/.test(resolver)) throw new Error(`${name} has no resolver; set RESOLVER=0x… or register the name first`)
    const tx = buildSetTextTx(resolver, name, records)
    console.log(JSON.stringify({ chainId: sepolia.id, ...tx }, null, 2))
    if (!process.env.PRIVATE_KEY) return console.log('PRIVATE_KEY not set: not broadcast.')

    const wallet = createWalletClient({ account: privateKeyToAccount(process.env.PRIVATE_KEY as Hex), chain: sepolia, transport })
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data })
    console.log(`sent ${hash}\nhttps://sepolia.etherscan.io/tx/${hash}`)
    await client.waitForTransactionReceipt({ hash })
    console.table(await readTextRecords(client, name, Object.keys(records)))
    return
  }
  throw new Error(`unknown command "${cmd}"`)
}

main().catch((e) => {
  console.error(e.shortMessage ?? e.message)
  process.exit(1)
})
