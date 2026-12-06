// Live reads for one seller's page (TRD 11): ENS records, the Sepolia escrow's jobs, and the statement on IPFS.
// Nothing here is hard-coded: addresses come from A's contracts/deployments/11155111.json, values from chain/ENS/IPFS.
import { cacheLife } from 'next/cache'
import { createPublicClient, erc20Abi, http, isAddress, type Address, type Hex } from 'viem'
import { sepolia } from 'viem/chains'
import { normalize } from 'viem/ens'
import { escrowAbi, JobState, RefundReason } from '@nocap/shared/escrow'
import { AUDIT_TEXT_KEYS } from '@nocap/shared/ens/keys'
import { readTextRecords } from '@nocap/shared/ens/text'
import deployment from '../../../../contracts/deployments/11155111.json'
import hubList from '../../../../config/hub-list.json'
import seedList from '../../../../config/seed-list.json'
import { asStatement, cidFromAuditLink, cidMatchesBytes, type HubList } from './statement'
import type { Statement } from '@nocap/shared/statement'

const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) })

export const ESCROW = deployment.Escrow as Address
export const CHAIN_ID = sepolia.id
export const EXPLORER = sepolia.blockExplorers.default.url
/** The hub and seed lists in this build (config/, published with every statement). Used only if their hash matches the statement's. */
export const HUB_LIST: HubList = hubList
export const SEED_LIST: unknown = seedList
/** Gateway for the statement JSON. Set IPFS_GATEWAY to the team's Pinata gateway (e.g. https://<name>.mypinata.cloud). */
export const IPFS_GATEWAY = (process.env.IPFS_GATEWAY || 'https://ipfs.io').replace(/\/+$/, '')

export type Seller = {
  /** The URL segment: an ENS name, or a bare address before the name exists. */
  param: string
  name: string | null
  address: Address | null
  records: { realCustomers: string | null; auditedProfit: string | null; auditLink: string | null }
  error?: string
}

const firstLine = (e: unknown) => (e as Error).message.split('\n')[0]

export async function readSeller(param: string): Promise<Seller> {
  const empty = { realCustomers: null, auditedProfit: null, auditLink: null }
  if (isAddress(param)) return { param, name: null, address: param, records: empty }
  try {
    const name = normalize(param)
    const [address, r] = await Promise.all([
      client.getEnsAddress({ name }),
      readTextRecords(client, name, Object.values(AUDIT_TEXT_KEYS)),
    ])
    return {
      param,
      name,
      address,
      records: { realCustomers: r[AUDIT_TEXT_KEYS.realCustomers], auditedProfit: r[AUDIT_TEXT_KEYS.auditedProfit], auditLink: r[AUDIT_TEXT_KEYS.auditLink] },
    }
  } catch (e) {
    return { param, name: param, address: null, records: empty, error: firstLine(e) }
  }
}

// ---------------------------------------------------------------------------- jobs

export type SellerJob = {
  jobId: bigint
  buyer: Address
  amount: bigint
  state: JobState
  fundTx: Hex
  submitTx?: Hex
  evalTx?: Hex
  settleTx?: Hex
  refundReason?: RefundReason
}

export type SellerJobs = { jobs: SellerJob[]; decimals: number; symbol: string; fromBlock: bigint; toBlock: bigint }

const WINDOW = 1_000n // <= 2,000 like D's readers; viem's default Sepolia RPC refuses more than 1,000
const PARALLEL = 8
const FINAL = 64n // blocks behind the head before a window is treated as final and cached
const JOB_EVENTS = escrowAbi.filter(
  (x) => x.type === 'event' && ['JobFunded', 'JobSubmitted', 'EvaluationRequested', 'JobCompleted', 'JobRejected', 'JobRefunded'].includes(x.name),
)

/** One escrow event, reduced to what the job list shows. Plain strings, so a window can be cached. */
type JobEvent = { name: string; jobId: string; tx: Hex; buyer?: Address; seller?: Address; amount?: string; reason?: number }

async function readWindow(fromBlock: bigint, toBlock: bigint): Promise<JobEvent[]> {
  let logs
  try {
    logs = await client.getLogs({ address: ESCROW, events: JOB_EVENTS, fromBlock, toBlock, strict: true })
  } catch (e) {
    // A provider with a lower range cap: halve the window.
    if (toBlock - fromBlock < 100n) throw e
    const mid = (fromBlock + toBlock) / 2n
    return [...(await readWindow(fromBlock, mid)), ...(await readWindow(mid + 1n, toBlock))]
  }
  return logs.map((l) => {
    const a = l.args as { jobId: bigint; buyer?: Address; seller?: Address; amount?: bigint; reason?: number }
    return { name: l.eventName, jobId: String(a.jobId), tx: l.transactionHash, buyer: a.buyer, seller: a.seller, amount: a.amount?.toString(), reason: a.reason }
  })
}

/** A full window far enough behind the head never changes, so it is cached (Cache Components, `use cache`). */
async function readFinalWindow(fromBlock: string, toBlock: string): Promise<JobEvent[]> {
  'use cache'
  cacheLife('max')
  return readWindow(BigInt(fromBlock), BigInt(toBlock))
}

async function escrowEvents(from: bigint, head: bigint) {
  const windows: [bigint, bigint][] = []
  for (let a = from; a <= head; a += WINDOW) windows.push([a, a + WINDOW - 1n < head ? a + WINDOW - 1n : head])
  const out: JobEvent[] = []
  for (let i = 0; i < windows.length; i += PARALLEL) {
    const batch = await Promise.all(
      windows.slice(i, i + PARALLEL).map(([a, b]) => (b - a === WINDOW - 1n && b + FINAL <= head ? readFinalWindow(String(a), String(b)) : readWindow(a, b))),
    )
    out.push(...batch.flat())
  }
  return out
}

/**
 * Every escrow job sold by `seller`, from the escrow's deploy block to the head: tx hashes from the events
 * (TRD 3.4), current state from `jobs(id)` read at the same head block. Newest first.
 */
export async function readSellerJobs(seller: Address): Promise<SellerJobs> {
  const toBlock = await client.getBlockNumber()
  const fromBlock = BigInt(deployment.startBlock)
  const token = { address: deployment.MockUSDC as Address, abi: erc20Abi } as const
  const [events, [decimals, symbol]] = await Promise.all([
    escrowEvents(fromBlock, toBlock),
    client.multicall({ contracts: [{ ...token, functionName: 'decimals' }, { ...token, functionName: 'symbol' }], blockNumber: toBlock, allowFailure: false }),
  ])
  const byId = new Map<string, SellerJob>()
  for (const e of events) {
    if (e.name === 'JobFunded' && e.seller?.toLowerCase() === seller.toLowerCase())
      byId.set(e.jobId, { jobId: BigInt(e.jobId), buyer: e.buyer!, amount: BigInt(e.amount!), state: JobState.Funded, fundTx: e.tx })
  }
  for (const e of events) {
    const j = byId.get(e.jobId)
    if (!j) continue
    if (e.name === 'JobSubmitted') j.submitTx = e.tx
    if (e.name === 'EvaluationRequested') j.evalTx = e.tx
    if (e.name === 'JobCompleted' || e.name === 'JobRejected') j.settleTx = e.tx
    if (e.name === 'JobRefunded') {
      j.settleTx = e.tx
      j.refundReason = e.reason as RefundReason
    }
  }
  const jobs = [...byId.values()].sort((a, b) => (a.jobId < b.jobId ? 1 : -1))
  if (jobs.length > 0) {
    const states = await client.multicall({
      contracts: jobs.map((j) => ({ address: ESCROW, abi: escrowAbi, functionName: 'jobs', args: [j.jobId] }) as const),
      blockNumber: toBlock,
      allowFailure: false,
    })
    states.forEach((t, i) => (jobs[i].state = t[10] as JobState))
  }
  return { jobs, decimals, symbol, fromBlock, toBlock }
}

// ---------------------------------------------------------------------------- statement

export type StatementFetch =
  | { status: 'none' }
  | { status: 'error'; cid: string | null; url?: string; error: string }
  | { status: 'ok'; cid: string; url: string; statement: Statement; cidMatches: boolean | null }

/** The statement named by the seller's `audit-link` record (TRD 7.2): ipfs://<cid> of the statement JSON. */
export async function fetchStatement(auditLink: string | null): Promise<StatementFetch> {
  if (!auditLink) return { status: 'none' }
  const cid = cidFromAuditLink(auditLink)
  if (!cid) return { status: 'error', cid: null, error: `audit-link is not an IPFS CID: ${auditLink}` }
  const url = `${IPFS_GATEWAY}/ipfs/${cid}`
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return { status: 'error', cid, url, error: `gateway answered ${res.status}` }
    const bytes = new Uint8Array(await res.arrayBuffer())
    const statement = asStatement(JSON.parse(new TextDecoder().decode(bytes)))
    if (!statement) return { status: 'error', cid, url, error: 'the file at this CID is not a NoCap revenue statement' }
    return { status: 'ok', cid, url, statement, cidMatches: cidMatchesBytes(cid, bytes) }
  } catch (e) {
    return { status: 'error', cid, url, error: firstLine(e) }
  }
}
