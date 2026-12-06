// register_agent for D's sellers on Sepolia (TRD 10, 7.2, 8): an ERC-8004 identity on the official registry
// and the ENS records E left to the agent: nocap.enc-pubkey (needs the agent's own key pair) and the endpoints
// (only if a real, public URL is given; invariant 7).
//
//   pnpm --filter @nocap/agents register --dry-run    simulate every write, send nothing
//   pnpm --filter @nocap/agents register              for real; skips an agent already registered
//
// Env (services/agents/.env): RPC_URL, DEMO_MNEMONIC, PINATA_JWT, PINATA_GATEWAY. Optional, per agent:
// WEATHERBOT_ENDPOINT_MCP, WEATHERBOT_ENDPOINT_A2A, NEWSBOT_ENDPOINT_MCP, NEWSBOT_ENDPOINT_A2A.
// Gas for the agents comes from gas-faucet, a listed hub (TRD 6.3), like the seed's.
// Secrets (encryption secret keys) go to .state/ (git-ignored); public results to runs/sepolia-agents.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, formatEther, http, parseAbi, toBytes, toHex, type Hex } from 'viem'
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { normalize } from 'viem/ens'
import { identityRegistryAbi, pinataIpfs, registerAgent, type ToolContext } from '@nocap/agent-tools'
import { loadAddresses } from '@nocap/shared/addresses'
import { AGENT_TEXT_KEYS } from '@nocap/shared/ens/keys'
import { buildSetTextTx } from '@nocap/shared/ens/text'
import { newsAgentContext } from '../src/newsbot.js'
import { weatherAgentContext } from '../src/weatherbot.js'

const ENV_FILE = new URL('../.env', import.meta.url)
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE)
const fail = (m: string): never => { console.error(`register: ${m}`); process.exit(1) }
const env = (k: string) => process.env[k] || fail(`${k} is required in services/agents/.env`)
const DRY = process.argv.includes('--dry-run')
const log = (m: string) => console.log(`${DRY ? '[dry-run] ' : ''}${m}`)

const manifest = JSON.parse(readFileSync(new URL('../scenarios/manifest.json', import.meta.url), 'utf8')) as { wallets: { id: string; hdIndex?: number }[] }
const hd = (id: string) => manifest.wallets.find((w) => w.id === id)?.hdIndex ?? fail(`${id} has no hdIndex in scenarios/manifest.json`)
const account = (id: string) => privateKeyToAccount(toHex(mnemonicToAccount(env('DEMO_MNEMONIC'), { addressIndex: hd(id) }).getHdKey().privateKey!))

const AGENTS = [
  { id: 'weatherbot', ens: 'weatherbot.nocap.eth', name: 'WeatherBot', context: weatherAgentContext },
  { id: 'newsbot', ens: 'newsbot.nocap.eth', name: 'NewsBot', context: newsAgentContext },
]

const transport = http(env('RPC_URL'))
const client = createPublicClient({ chain: sepolia, transport })
if ((await client.getChainId()) !== sepolia.id) fail('RPC_URL is not Sepolia')
const addresses = loadAddresses(sepolia.id)
const registry = addresses.identityRegistry ?? fail('no ERC-8004 identity registry for Sepolia in contracts/deployments')
const ipfs = pinataIpfs({ jwt: env('PINATA_JWT'), gateway: env('PINATA_GATEWAY') })

const stateDir = new URL('../.state/', import.meta.url)
const stateFile = new URL('registered-sepolia.json', stateDir)
const runFile = new URL('../runs/sepolia-agents.json', import.meta.url)
const state: Record<string, Record<string, unknown>> = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {}
const run: Record<string, Record<string, unknown>> = existsSync(runFile) ? JSON.parse(readFileSync(runFile, 'utf8')) : {}

const faucet = account('gas-faucet')

for (const a of AGENTS) {
  const agent = account(a.id)
  const ctx: ToolContext = { client: client as never, wallet: createWalletClient({ account: agent, chain: sepolia, transport }), addresses, ipfs }
  log(`${a.name} ${agent.address} (${a.ens})`)
  if (state[a.id]?.agentId) { log(`  already registered: agent #${state[a.id].agentId}, skipping`); continue }
  const owned = await client.readContract({ address: registry, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [agent.address] })
  if (owned > 0n) fail(`${agent.address} already owns an ERC-8004 identity but .state/registered-sepolia.json has no record of it (its encryption secret is lost?). Not registering twice.`)

  // ENS first: the agent must hold the text roles on its own name (E's ens:setup agent), else stop before any write.
  const resolver = await client.getEnsResolver({ name: normalize(a.ens) })
  if (!resolver || /^0x0{40}$/.test(resolver)) fail(`${a.ens} has no resolver: E runs ens:setup agent ${a.id} ${agent.address}`)
  const ensAddr = await client.getEnsAddress({ name: normalize(a.ens) })
  if (ensAddr?.toLowerCase() !== agent.address.toLowerCase()) fail(`${a.ens} resolves to ${ensAddr}, not ${agent.address}`)
  const endpointMcp = process.env[`${a.id.toUpperCase()}_ENDPOINT_MCP`] || undefined
  const endpointA2a = process.env[`${a.id.toUpperCase()}_ENDPOINT_A2A`] || undefined
  const probe: Record<string, string> = { [AGENT_TEXT_KEYS.encPubkey]: `0x${'00'.repeat(32)}` }
  if (endpointMcp) probe[AGENT_TEXT_KEYS.endpointMcp] = endpointMcp
  if (endpointA2a) probe[AGENT_TEXT_KEYS.endpointA2a] = endpointA2a
  const tx = buildSetTextTx(resolver, a.ens, probe)
  await client.call({ account: agent.address, to: tx.to, data: tx.data }).catch((e) => fail(`${agent.address} can't set its text records on ${a.ens} (${e.shortMessage ?? e.message}). E: ens:setup agent ${a.id} ${agent.address}`))
  log(`  ENS: can write ${Object.keys(probe).join(', ')}`)

  // ERC-8004 registration file (the spec in contracts/lib/erc-8004-contracts/ERC8004SPEC.md), pinned so agentURI resolves.
  const description = JSON.parse(a.context).description ?? a.name
  const services: { name: string; endpoint: string; version?: string }[] = [{ name: 'ENS', endpoint: a.ens, version: 'v1' }]
  if (endpointMcp) services.push({ name: 'MCP', endpoint: endpointMcp })
  if (endpointA2a) services.push({ name: 'A2A', endpoint: endpointA2a })
  const file = { type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: a.name, description: `${description} Team-run NoCap demo agent.`, services, x402Support: false, active: true, supportedTrust: ['reputation'] }
  const metadata = [
    { metadataKey: 'agent-context', metadataValue: toHex(toBytes(a.context)) },
    { metadataKey: 'capabilities', metadataValue: toHex(toBytes((JSON.parse(a.context).capabilities as string[]).join(','))) },
  ]

  // The official registry stores agent-context on-chain: ~4.3M gas for a 900-byte context. Estimate, don't guess.
  const regGas = await client.estimateContractGas({ address: registry, abi: identityRegistryAbi, functionName: 'register', args: [`ipfs://${'b'.repeat(59)}`, metadata], account: agent.address })
  const ensGas = await client.estimateGas({ account: agent.address, to: tx.to, data: tx.data })
  const need = (await client.estimateFeesPerGas()).maxFeePerGas * 2n * (regGas + ensGas + 100_000n)
  const have = await client.getBalance({ address: agent.address })
  if (DRY) {
    log(`  ERC-8004 register: estimates ${regGas} gas, ENS ${ensGas}. Would pin a registration file (${services.map((s) => s.name).join(', ')}) and fund ${formatEther(need > have ? need - have : 0n)} ETH from gas-faucet`)
    continue
  }

  if (have < need) {
    const hash = await createWalletClient({ account: faucet, chain: sepolia, transport }).sendTransaction({ to: agent.address, value: need - have })
    await client.waitForTransactionReceipt({ hash })
    log(`  gas: ${formatEther(need - have)} ETH from gas-faucet (${hash})`)
  }
  const cid = await ipfs.add(new TextEncoder().encode(JSON.stringify(file, null, 2)))
  const agentURI = `ipfs://${cid}`
  log(`  registration file ${agentURI}`)
  const r = await registerAgent(ctx, { agentURI, agentContext: a.context, ensName: a.ens, endpointMcp, endpointA2a })
  const pub = { address: agent.address, ens: a.ens, agentId: r.agentId.toString(), agentURI, registerTx: r.registerTx, ensTx: r.ensTx as Hex, encPubkey: r.encryption.publicKey, agentRegistry: `eip155:${sepolia.id}:${registry}` }
  state[a.id] = { ...pub, encSecretKey: r.encryption.secretKey }
  run[a.id] = pub
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(stateFile, JSON.stringify(state, null, 2))
  writeFileSync(runFile, JSON.stringify(run, null, 2) + '\n')
  log(`  agent #${pub.agentId}: register ${pub.registerTx}, ENS ${pub.ensTx}`)
}
log(DRY ? 'dry run done: nothing sent' : `done. Public: services/agents/runs/sepolia-agents.json (commit it). Secret: services/agents/.state/registered-sepolia.json (back it up)`)
