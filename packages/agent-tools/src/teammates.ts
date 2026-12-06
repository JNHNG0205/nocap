// TRD 10 tools that wrap teammates' work: E's ENS records and discovery, the official ERC-8004 registry
// (ours on Tachi), and B's auditor CLI. D only calls them; their formats belong to E and B.
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { AGENT_TEXT_KEYS, AUDIT_TEXT_KEYS, parseAgentContext, type AgentContext } from '@nocap/shared/ens/keys'
import { buildSetTextTx, readTextRecords } from '@nocap/shared/ens/text'
import { normalize } from 'viem/ens'
import { erc20Abi, parseAbi, parseEventLogs, toBytes, toHex, type Address, type Hex, type PublicClient } from 'viem'
import { sellerStakeAbi } from '@nocap/shared'
import { generateEncryptionKeyPair } from './delivery.js'
import type { ToolContext } from './index.js'

// Official ERC-8004 IdentityRegistry (erc-8004-contracts b9e466c); IdentityRegistryLite has the same selectors.
export const identityRegistryAbi = parseAbi([
  'function register(string agentURI, (string metadataKey, bytes metadataValue)[] metadata) returns (uint256 agentId)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
])

export type RegisterInput = {
  /** Where the agent's registration file lives (ERC-8004 agentURI). */
  agentURI: string
  /** The exact agent-context string (TRD 7.2): capabilities, outputSchema, price. */
  agentContext: string
  /** Sepolia: the agent's subname, already created by E (`pnpm --filter @nocap/shared ens:setup agent <label> <addr>`). Omit on Tachi (no ENS, TRD 2.1). */
  ensName?: string
  endpointMcp?: string
  endpointA2a?: string
  refundTerms?: string
}

/**
 * register_agent (TRD 10): an ERC-8004 identity with agent-context as metadata, then the agent's own ENS
 * records (agent-context, endpoints, refund terms, nocap.enc-pubkey), and a fresh encryption key pair.
 * Keep `encryption.secretKey`: it decrypts every delivery to this agent as a buyer.
 */
export async function registerAgent(ctx: ToolContext, input: RegisterInput) {
  if (!parseAgentContext(input.agentContext)) throw new Error('agentContext needs capabilities, outputSchema and price (TRD 7.2)')
  const registry = ctx.addresses.identityRegistry
  if (!registry) throw new Error(`no ERC-8004 identity registry for chain ${ctx.addresses.chainId} in contracts/deployments`)
  const encryption = generateEncryptionKeyPair()

  const capabilities = JSON.parse(input.agentContext).capabilities as string[]
  const metadata = [
    { metadataKey: 'agent-context', metadataValue: toHex(toBytes(input.agentContext)) },
    { metadataKey: 'capabilities', metadataValue: toHex(toBytes(capabilities.join(','))) },
  ]
  const { request } = await ctx.client.simulateContract({
    address: registry,
    abi: identityRegistryAbi,
    functionName: 'register',
    args: [input.agentURI, metadata],
    account: ctx.wallet.account,
  })
  const registerTx = await ctx.wallet.writeContract(request as never)
  const r = await ctx.client.waitForTransactionReceipt({ hash: registerTx })
  if (r.status !== 'success') throw new Error(`register reverted: ${registerTx}`)
  const [registered] = parseEventLogs({ abi: identityRegistryAbi, eventName: 'Registered', logs: r.logs })
  if (!registered) throw new Error('register: no Registered event')

  let ensTx: Hex | undefined
  if (input.ensName) {
    const resolver = await ctx.client.getEnsResolver({ name: normalize(input.ensName) })
    if (!resolver || /^0x0{40}$/.test(resolver)) {
      throw new Error(`${input.ensName} has no resolver: E creates it with ens:setup agent <label> ${ctx.wallet.account.address}`)
    }
    const records: Record<string, string> = { [AGENT_TEXT_KEYS.context]: input.agentContext, [AGENT_TEXT_KEYS.encPubkey]: encryption.publicKey }
    if (input.endpointMcp) records[AGENT_TEXT_KEYS.endpointMcp] = input.endpointMcp
    if (input.endpointA2a) records[AGENT_TEXT_KEYS.endpointA2a] = input.endpointA2a
    if (input.refundTerms) records[AGENT_TEXT_KEYS.refundTerms] = input.refundTerms
    const tx = buildSetTextTx(resolver, input.ensName, records)
    ensTx = await ctx.wallet.sendTransaction({ to: tx.to, data: tx.data, account: ctx.wallet.account, chain: ctx.wallet.chain })
    const er = await ctx.client.waitForTransactionReceipt({ hash: ensTx })
    if (er.status !== 'success') throw new Error(`ENS setText reverted: ${ensTx} (does ${ctx.wallet.account.address} hold the text roles?)`)
  }
  return { agentId: registered.args.agentId, registerTx, ensTx, encryption }
}

export type DiscoveredAgent = {
  name: string
  context: AgentContext
  endpointMcp: string | null
  endpointA2a: string | null
  refundTerms: string | null
  encPubkey: string | null
  /** Written only by the NoCap auditor (TRD 7.3). null = never audited. */
  realCustomers: number | null
  auditedProfit: string | null
  auditLink: string | null
}

const KEYS = [...Object.values(AGENT_TEXT_KEYS), ...Object.values(AUDIT_TEXT_KEYS)]

/**
 * discover_agents (TRD 10, 7.3): reads each name's records live from ENS and keeps sellers that list the
 * capability and, if asked, have at least `minRealCustomers` (an unaudited seller has none). ENS can't
 * list subnames, so the caller passes the names (the dashboard uses NOCAP_AGENT_NAMES the same way).
 */
export async function discoverAgents(
  client: Pick<PublicClient, 'getEnsText'>,
  input: { names: string[]; capability: string; minRealCustomers?: number },
): Promise<DiscoveredAgent[]> {
  const found: DiscoveredAgent[] = []
  for (const name of input.names) {
    const r = await readTextRecords(client as PublicClient, name, KEYS)
    const context = parseAgentContext(r[AGENT_TEXT_KEYS.context])
    if (!context?.capabilities.includes(input.capability)) continue
    const rc = r[AUDIT_TEXT_KEYS.realCustomers]
    const realCustomers = rc != null && /^\d+$/.test(rc) ? Number(rc) : null
    if ((input.minRealCustomers ?? 0) > (realCustomers ?? 0)) continue
    found.push({
      name,
      context,
      endpointMcp: r[AGENT_TEXT_KEYS.endpointMcp],
      endpointA2a: r[AGENT_TEXT_KEYS.endpointA2a],
      refundTerms: r[AGENT_TEXT_KEYS.refundTerms],
      encPubkey: r[AGENT_TEXT_KEYS.encPubkey],
      realCustomers,
      auditedProfit: r[AUDIT_TEXT_KEYS.auditedProfit],
      auditLink: r[AUDIT_TEXT_KEYS.auditLink],
    })
  }
  return found
}

// B's auditor runs as its own CLI (services/auditor/src/cli.ts), with its own .env: ETHERSCAN_API_KEY,
// AUDITOR_PRIVATE_KEY, SEPOLIA_RPC_URL. Same flags as its package.json scripts.
const AUDITOR_DIR = fileURLToPath(new URL('../../../services/auditor/', import.meta.url))
const run = promisify(execFile)
async function auditorCli(args: string[]) {
  const flags = ['--experimental-sqlite', '--no-warnings=ExperimentalWarning', '--env-file-if-exists=.env', '--import', 'tsx', 'src/cli.ts']
  try {
    const { stdout } = await run(process.execPath, [...flags, ...args], { cwd: AUDITOR_DIR, maxBuffer: 16 << 20 })
    return { stdout, failed: false }
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; code?: number }
    // rerun exits 1 on a mismatch and still prints its report.
    if (err.code === 1 && err.stdout?.includes('MISMATCH')) return { stdout: err.stdout, failed: true }
    const out = err.stderr || err.stdout || String(e)
    throw new Error(`auditor ${args[0]} failed: ${out.match(/^\w*Error: .*$/m)?.[0] ?? out.trim().split('\n').slice(-3).join(' | ')}`)
  }
}

/**
 * audit_revenue (TRD 10, 6): B's `audit` then `publish` (signs, writes the ENS audit records), then pins
 * the exact statement file so its audit-link CID resolves. Fails if the pinned CID differs from B's.
 */
export async function auditRevenue(ctx: Pick<ToolContext, 'ipfs' | 'addresses'>, input: { seller: Address; ensName?: string }) {
  const auditArgs = ['audit', input.seller, '--chain', String(ctx.addresses.chainId), ...(input.ensName ? ['--ens', input.ensName] : [])]
  const audit = await auditorCli(auditArgs)
  const file = audit.stdout.match(/^written (.+)$/m)?.[1]?.trim()
  if (!file) throw new Error(`auditor audit: no statement file in its output`)
  const publish = await auditorCli(['publish', file])
  const cid = publish.stdout.match(/^cid (\S+)$/m)?.[1]
  if (!cid) throw new Error('auditor publish: no CID in its output')
  const pinned = await ctx.ipfs.add(new Uint8Array(readFileSync(file)))
  if (pinned !== cid) throw new Error(`pinned statement CID ${pinned} differs from the auditor's ${cid}`)
  const statement = JSON.parse(readFileSync(file, 'utf8'))
  return { cid, statementHash: statement.statementHash as Hex, totals: statement.totals, file, ensWritten: /ENS audit records written/.test(publish.stdout) }
}

/** rerun_audit (TRD 10, 6.8): fetch the published statement by CID and have B's auditor recompute it. */
export async function rerunAudit(ctx: Pick<ToolContext, 'ipfs'>, input: { cid: string }) {
  const bytes = await ctx.ipfs.get(input.cid)
  const file = join(mkdtempSync(join(tmpdir(), 'nocap-rerun-')), `${input.cid}.json`)
  writeFileSync(file, bytes)
  const { stdout, failed } = await auditorCli(['rerun', file])
  return { match: !failed && /^MATCH /m.test(stdout), report: stdout.trim() }
}

/**
 * Seller stake (PRD 6.7, TRD 9.4), role C's SellerStake: approve its token, then `stake(amount)` from the
 * seller's own wallet. The token is read from the contract. Sepolia's SellerStake is "SellerStake" in
 * contracts/deployments/11155111.json. Withdrawal is two-step and waits out open challenges.
 */
export async function stakeSeller(ctx: Pick<ToolContext, 'client' | 'wallet'>, input: { sellerStake: Address; amount: bigint }) {
  if (input.amount <= 0n) throw new Error('stake amount must be positive')
  const me = ctx.wallet.account.address
  const token = await ctx.client.readContract({ address: input.sellerStake, abi: sellerStakeAbi, functionName: 'token' })
  const balance = await ctx.client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [me] })
  if (balance < input.amount) throw new Error(`${me} holds ${balance} of token ${token}, needs ${input.amount} to stake`)
  let approveTx: Hex | undefined
  if ((await ctx.client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [me, input.sellerStake] })) < input.amount) {
    approveTx = await ctx.wallet.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [input.sellerStake, input.amount] })
    if ((await ctx.client.waitForTransactionReceipt({ hash: approveTx })).status !== 'success') throw new Error(`approve reverted: ${approveTx}`)
  }
  const { request } = await ctx.client.simulateContract({ address: input.sellerStake, abi: sellerStakeAbi, functionName: 'stake', args: [input.amount], account: ctx.wallet.account })
  const stakeTx = await ctx.wallet.writeContract(request as never)
  const r = await ctx.client.waitForTransactionReceipt({ hash: stakeTx })
  if (r.status !== 'success') throw new Error(`stake reverted: ${stakeTx}`)
  const [staked] = parseEventLogs({ abi: sellerStakeAbi, eventName: 'Staked', logs: r.logs })
  if (!staked) throw new Error('stake: no Staked event')
  return { stakeTx, approveTx, newStake: staked.args.newStake }
}
