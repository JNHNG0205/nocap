// ENSv2 setup for NoCap on Sepolia (TRD 7.1, 7.3).
//
//   pnpm --filter @nocap/shared ens:setup parent                       register nocap.eth + its UserRegistry
//   pnpm --filter @nocap/shared ens:setup agent <label> <agentAddr>    resolver + roles + <label>.nocap.eth
//   pnpm --filter @nocap/shared ens:setup grant-text <label> <account> <key...>   e.g. the ENSIP-25 key later
//   pnpm --filter @nocap/shared ens:setup acl <label> <agentAddr>     prove: agent can't write audit keys, auditor can
//
// Env: PRIVATE_KEY (NoCap admin; without it every step is simulated and printed, nothing is sent)
//      ADMIN_ADDRESS (for dry runs without a key), AUDITOR_ADDRESS (defaults to the admin), SEPOLIA_RPC_URL.
import { ethRegistrarGetRegisterPriceSnippet, ethRegistrarRegisterSnippet } from '@ensdomains/ensjs-abi/v2/ethRegistrar'
import { permissionedRegistryGetStateSnippet, permissionedRegistryGetSubregistrySnippet } from '@ensdomains/ensjs-abi/v2/permissionedRegistry'
import { eacErrors } from '@ensdomains/ensjs-abi/v2/enhancedAccessControl'
import { verifiableFactoryDeployProxySnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory'
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  http,
  isAddress,
  parseEventLogs,
  keccak256,
  labelhash,
  stringToHex,
  type Address,
  type Hex,
} from 'viem'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { privateKeyToAccount } from 'viem/accounts'
import { normalize } from 'viem/ens'
import { sepolia } from 'viem/chains'
import {
  AUDIT_TEXT_KEYS,
  ENSV2_SEPOLIA,
  NOCAP_PARENT,
  approveRegistrarTx,
  dnsEncode,
  permissionedResolverAbi,
  commitTx,
  commitmentArgs,
  createSubnameTx,
  deployAgentResolverTx,
  deployUserRegistryTx,
  grantAgentResolverRolesTx,
  grantTextKeysTx,
  makeCommitmentAbi,
  mintMockUsdcTx,
  registerTx,
  setParentTx,
  type Registration,
  type UnsignedTx,
} from '../src/ens/index.js'

const ONE_YEAR = 31_536_000n
const transport = http(process.env.SEPOLIA_RPC_URL, { timeout: 30_000, retryCount: 3 })
const client = createPublicClient({ chain: sepolia, transport })
const account = process.env.PRIVATE_KEY ? privateKeyToAccount(process.env.PRIVATE_KEY as Hex) : undefined
const wallet = account && createWalletClient({ account, chain: sepolia, transport })
const admin = (account?.address ?? process.env.ADMIN_ADDRESS) as Address | undefined
const auditor = (process.env.AUDITOR_ADDRESS as Address | undefined) ?? admin
const parentLabel = NOCAP_PARENT.replace(/\.eth$/, '')
const live = !!wallet

function need(addr: string | undefined, what: string): Address {
  if (!addr || !isAddress(addr)) throw new Error(`${what} missing or not an address`)
  return addr
}

function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null
    if (r?.data) return `${r.data.errorName}(${(r.data.args ?? []).join(', ')})`
    return e.shortMessage
  }
  return String(e)
}

// Simulate from `from`, print, and send when we have the key. Returns the tx hash or null.
async function step(title: string, t: UnsignedTx, from: Address = need(admin, 'admin')): Promise<Hex | null> {
  console.log(`\n▸ ${title}\n  to   ${t.to}\n  data ${t.data.slice(0, 74)}${t.data.length > 74 ? '…' : ''}`)
  try {
    await client.call({ account: from, to: t.to, data: t.data })
    console.log('  simulate: ok')
  } catch (e) {
    console.log(`  simulate: REVERTS ${revertReason(e)}`)
    if (live) throw new Error(`stopping: "${title}" would revert`)
    return null
  }
  if (!wallet) return null
  const hash = await wallet.sendTransaction({ to: t.to, data: t.data })
  await client.waitForTransactionReceipt({ hash })
  console.log(`  sent https://sepolia.etherscan.io/tx/${hash}`)
  return hash
}

// Deployed proxy addresses, read from ProxyDeployed events, so a re-run (or another script) finds them.
// A not-yet-deployed proxy's address is what deployProxy would return (CREATE2 with a fixed salt).
const stateFile = process.env.ENS_STATE_FILE ?? 'ens-deployments.json'
const saved: Record<string, Address> = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {}

async function proxyFor(key: string, t: UnsignedTx): Promise<{ address: Address; deployed: boolean }> {
  const known = saved[key]
  if (known && ((await client.getCode({ address: known })) ?? '0x') !== '0x') return { address: known, deployed: true }
  const { args } = decodeFunctionData({ abi: verifiableFactoryDeployProxySnippet, data: t.data })
  const { result } = await client.simulateContract({
    account: need(admin, 'admin'),
    address: ENSV2_SEPOLIA.verifiableFactory,
    abi: verifiableFactoryDeployProxySnippet,
    functionName: 'deployProxy',
    args,
  })
  return { address: result, deployed: false }
}

async function deployOnce(title: string, key: string, t: UnsignedTx): Promise<Address> {
  const p = await proxyFor(key, t)
  console.log(`${key}: ${p.address}${p.deployed ? ' (already deployed)' : ''}`)
  if (p.deployed) return p.address
  const hash = await step(title, t)
  if (!hash) return p.address
  const { logs } = await client.getTransactionReceipt({ hash })
  const [ev] = parseEventLogs({ abi: verifiableFactoryDeployProxySnippet, eventName: 'ProxyDeployed', logs })
  saved[key] = ev.args.proxyAddress
  writeFileSync(stateFile, JSON.stringify(saved, null, 2) + '\n')
  return ev.args.proxyAddress
}

async function parentState() {
  return client.readContract({
    address: ENSV2_SEPOLIA.ethRegistry,
    abi: permissionedRegistryGetStateSnippet,
    functionName: 'getState',
    args: [BigInt(labelhash(parentLabel))],
  })
}

async function existingUserRegistry(): Promise<Address | null> {
  const a = await client.readContract({ address: ENSV2_SEPOLIA.ethRegistry, abi: permissionedRegistryGetSubregistrySnippet, functionName: 'getSubregistry', args: [parentLabel] })
  return /^0x0{40}$/i.test(a) ? null : a
}

async function setupParent() {
  const owner = need(admin, 'admin (PRIVATE_KEY or ADMIN_ADDRESS)')
  console.log(`admin ${owner}   parent ${NOCAP_PARENT}   mode ${live ? 'LIVE' : 'dry run'}`)
  const state = await parentState()
  if (state.status !== 0) {
    console.log(`${NOCAP_PARENT} is already registered (status ${state.status}, expiry ${new Date(Number(state.expiry) * 1000).toISOString()}); owner ${state.latestOwner}`)
    console.log('subregistry', await existingUserRegistry())
    return
  }

  // 1. UserRegistry for *.nocap.eth (deployed first so register() can point the name at it).
  const userRegistry = await deployOnce('deploy UserRegistry', `${NOCAP_PARENT}:userRegistry`, deployUserRegistryTx(NOCAP_PARENT, owner))

  // 2. Pay in Mock USDC (ENSv2 registration takes an ERC-20; the mock has an open mint).
  const [base, premium] = await client.readContract({
    address: ENSV2_SEPOLIA.ethRegistrar,
    abi: ethRegistrarGetRegisterPriceSnippet,
    functionName: 'getRegisterPrice',
    args: [parentLabel, ONE_YEAR, ENSV2_SEPOLIA.mockUsdc],
  })
  const price = base + premium
  console.log(`price for 1 year: ${price} (Mock USDC base units)`)
  await step('mint Mock USDC', mintMockUsdcTx(owner, price))
  await step('approve registrar', approveRegistrarTx(price))

  // 3. Commit, wait, register. The secret is derived from the key so a crashed run can resume with it.
  const secret = keccak256(stringToHex(`${process.env.PRIVATE_KEY ?? owner}:${NOCAP_PARENT}`))
  const r: Registration = { label: parentLabel, owner, secret, subregistry: userRegistry, resolver: '0x0000000000000000000000000000000000000000', duration: ONE_YEAR }
  const commitment = await client.readContract({ address: ENSV2_SEPOLIA.ethRegistrar, abi: makeCommitmentAbi, functionName: 'makeCommitment', args: commitmentArgs(r) })
  await step('commit', commitTx(commitment))

  if (!live) {
    console.log(`\n▸ register (after the commitment age)\n  to   ${registerTx(r).to}\n  (not simulated in a dry run: needs the commit on-chain)`)
    console.log(`\n▸ setParent on UserRegistry → ETHRegistry, "${parentLabel}" (after register)`)
    return
  }
  await waitForCommitment(r)
  await step('register', registerTx(r))
  await step('setParent', setParentTx(userRegistry, parentLabel))
  console.log(`\n${NOCAP_PARENT} registered. Subregistry: ${userRegistry}`)
}

// register() reverts with CommitmentTooNew(commitment, validFrom, blockTimestamp) until the commitment ages.
async function waitForCommitment(r: Registration) {
  for (;;) {
    try {
      const { args } = decodeFunctionData({ abi: ethRegistrarRegisterSnippet, data: registerTx(r).data })
      await client.simulateContract({ account: r.owner, address: ENSV2_SEPOLIA.ethRegistrar, abi: ethRegistrarRegisterSnippet, functionName: 'register', args })
      return
    } catch (e) {
      const r = e instanceof BaseError ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null) : null
      if (r?.data?.errorName !== 'CommitmentTooNew') throw e
      const [, validFrom, now] = r.data.args as [Hex, bigint, bigint]
      const wait = Number(validFrom - now) + 3
      console.log(`  commitment too new, waiting ${wait}s`)
      await new Promise((res) => setTimeout(res, wait * 1000))
    }
  }
}

async function setupAgent(label: string, agent: Address) {
  const owner = need(admin, 'admin (PRIVATE_KEY or ADMIN_ADDRESS)')
  const name = normalize(`${label}.${NOCAP_PARENT}`)
  console.log(`agent ${name} → ${agent}   admin ${owner}   auditor ${auditor}   mode ${live ? 'LIVE' : 'dry run'}`)

  const state = await parentState()
  const userRegistry = (await existingUserRegistry()) ?? (await proxyFor(`${NOCAP_PARENT}:userRegistry`, deployUserRegistryTx(NOCAP_PARENT, owner))).address
  if (state.status === 0) console.log(`note: ${NOCAP_PARENT} isn't registered yet; using the predicted UserRegistry ${userRegistry}`)

  const resolver = await deployOnce('deploy agent resolver (addr record = agent)', `${name}:resolver`, deployAgentResolverTx(name, owner, agent))

  await step('grant roles: agent → own text keys + data records; auditor → audit keys', grantAgentResolverRolesTx(resolver, agent, need(auditor, 'auditor')))
  const expiry = state.status === 0 ? BigInt(Math.floor(Date.now() / 1000)) + ONE_YEAR : state.expiry
  await step(`create subname ${name} (owner ${agent}, roleBitmap 0)`, createSubnameTx(userRegistry, label, agent, resolver, expiry))

  if (live) {
    console.log('\nresolves to', await client.getEnsAddress({ name }), 'via resolver', await client.getEnsResolver({ name }))
    console.log(`next: AGENT key runs  pnpm --filter @nocap/shared ens write ${name} agent-context='{…}'`)
  }
}

async function grantText(label: string, accountToGrant: Address, keys: string[]) {
  const name = normalize(`${label}.${NOCAP_PARENT}`)
  const resolver = await client.getEnsResolver({ name })
  if (/^0x0{40}$/i.test(resolver)) throw new Error(`${name} has no resolver`)
  await step(`grant ${keys.join(', ')} to ${accountToGrant}`, grantTextKeysTx(resolver, accountToGrant, keys))
}

// TRD 7.3 check without sending anything: the agent writing an audit key must revert, the auditor must not.
async function checkAcl(label: string, agent: Address) {
  const name = normalize(`${label}.${NOCAP_PARENT}`)
  const resolver = await client.getEnsResolver({ name })
  const args = [dnsEncode(name), AUDIT_TEXT_KEYS.auditedProfit, '1000000'] as const
  const tryAs = async (who: string, from: Address) => {
    try {
      await client.simulateContract({ account: from, address: resolver, abi: [...permissionedResolverAbi, ...eacErrors], functionName: 'setText', args })
      return `${who}: allowed`
    } catch (e) {
      return `${who}: reverts ${revertReason(e)}`
    }
  }
  console.log(`setText(${name}, audited-profit) on resolver ${resolver}`)
  console.log(' ', await tryAs('agent  ', agent))
  console.log(' ', await tryAs('auditor', need(auditor, 'auditor')))
}

async function main() {
  const [cmd, a, b, ...rest] = process.argv.slice(2)
  if (cmd === 'parent') return setupParent()
  if (cmd === 'agent' && a) return setupAgent(a, need(b, 'agent address'))
  if (cmd === 'grant-text' && a) return grantText(a, need(b, 'account'), rest)
  if (cmd === 'acl' && a) return checkAcl(a, need(b, 'agent address'))
  throw new Error('usage: ens:setup <parent | agent <label> <addr> | grant-text <label> <addr> <key...> | acl <label> <addr>>')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
