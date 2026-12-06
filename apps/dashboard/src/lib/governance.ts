// Governance view data (TRD 9, 11; PRD 9.3). Everything shown is read live from Sepolia: the Bloxchain governed
// account's own ledger (getTransactionHistory, getFunctionSchema, roles), its TransactionEvent logs (tx hashes) and
// the governed targets. Only contract addresses come from contracts/deployments/11155111.json.
// Rejected attempts are reverted transactions, which leave no log and no ledger record. JSON-RPC can't list an
// address's transactions, so those come from a Blockscout indexer (SEPOLIA_BLOCKSCOUT_URL), and the page says so.
import { ALL_ERROR_ABI, ENGINE_BLOX_EVENTS_ABI, TX_STATUS_NAMES, TxAction, decodeRevert } from '@bloxchain/sdk'
import { basicAccountAbi } from '@bloxchain/sdk/abi'
import {
  BaseError,
  HttpRequestError,
  createPublicClient,
  decodeAbiParameters,
  decodeFunctionData,
  http,
  parseAbi,
  parseAbiItem,
  type Abi,
  type AbiFunction,
  type Address,
  type Hex,
  type Transport,
} from 'viem'
import { sepolia } from 'viem/chains'
import { cacheLife } from 'next/cache'
import deployments from '../../../../contracts/deployments/11155111.json'
// Forge-generated ABIs kept in @nocap/shared. Imported as JSON: the package's TS barrel uses `.js` specifiers that
// Turbopack does not resolve to `.ts`.
import feedbackJson from '../../../../packages/shared/src/abi/Feedback.json'
import seedListJson from '../../../../packages/shared/src/abi/SeedList.json'
import sellerStakeJson from '../../../../packages/shared/src/abi/SellerStake.json'

// This page makes ~100 reads (no multicall: the account's views are read as the owner address). Infura's free tier
// allows 500 credits/s and an eth_call costs 80, so ~6 calls/s; it answers a burst with -32005 "Too Many Requests"
// (viem: "Request exceeds defined limit"). No JSON-RPC batching: Infura bills every call in a batch, and a throttled
// batch comes back as bare error objects without ids, which viem reads as empty results ("returned no data").
// Instead every request goes through one pacer: at most MAX_IN_FLIGHT at a time, and a gap between starts that
// grows on a rate-limit reply (the request is then retried) and shrinks again on success. Measured on Infura's free
// tier: eth_call every 250 ms is never throttled, every 170 ms sometimes, so the gap settles near 250 ms (~25 s for
// the page). Public RPCs never throttle it, so they run at full concurrency.
const MAX_IN_FLIGHT = 8
const MAX_GAP_MS = 600
const RATE_LIMIT_RETRIES = 20 // the key may be shared with other servers, so give way rather than fail
const OTHER_RETRIES = 2 // 5xx, timeouts, network errors

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let inFlight = 0
let gapMs = 0 // spacing between request starts
let nextStart = 0 // earliest start of the next request (ms since epoch)
let lastBump = 0 // replies to requests already in flight report the same overload: grow the gap once per gap
const waiting: (() => void)[] = []

async function acquire() {
  if (inFlight < MAX_IN_FLIGHT) inFlight++
  else await new Promise<void>((r) => waiting.push(r)) // release() hands its slot over
  const now = Date.now()
  const at = Math.max(now, nextStart)
  nextStart = at + gapMs
  if (at > now) await sleep(at - now)
}
function release() {
  const next = waiting.shift()
  if (next) next()
  else inFlight--
}

/** -32005 is both Infura's rate limit and its eth_getLogs result cap ("query returned more than 10000 results"). */
function isRateLimit(e: unknown): boolean {
  const err = e as BaseError
  const text = `${err.details ?? ''} ${err.message ?? ''}`
  if (/more than \d+ results|block range|query timeout/i.test(text)) return false
  return !!err.walk?.((x) => {
    const { code, status } = x as { code?: number; status?: number }
    return status === 429 || code === 429 || code === -32005
  })
}
function isTransient(e: unknown): boolean {
  const err = e as BaseError
  return !!err.walk?.((x) => {
    const { status, name } = x as { status?: number; name?: string }
    return (status !== undefined && status >= 500) || name === 'TimeoutError' || (x instanceof HttpRequestError && status === undefined)
  })
}

const rpc = http(process.env.SEPOLIA_RPC_URL, { retryCount: 0 }) // retries are paced below
const paced: Transport = (opts) => {
  const t = rpc(opts)
  const request = (async (args: Parameters<typeof t.request>[0]) => {
    for (let limited = 0, other = 0; ; ) {
      await acquire()
      try {
        const result = await t.request(args)
        gapMs = Math.max(0, gapMs - 2)
        return result
      } catch (e) {
        if (isRateLimit(e) && limited++ < RATE_LIMIT_RETRIES) {
          const now = Date.now()
          if (now - lastBump > gapMs) {
            gapMs = Math.min(MAX_GAP_MS, Math.max(150, Math.round(gapMs * 1.5)))
            lastBump = now
          }
          nextStart = Math.max(nextStart, now + gapMs)
        } else if (isTransient(e) && other++ < OTHER_RETRIES) await sleep(500)
        else throw e
      } finally {
        release()
      }
    }
  }) as typeof t.request
  return { ...t, request }
}

const client = createPublicClient({ chain: sepolia, transport: paced })
export const EXPLORER = sepolia.blockExplorers.default.url
const BLOCKSCOUT = process.env.SEPOLIA_BLOCKSCOUT_URL ?? 'https://eth-sepolia.blockscout.com'
// Infura caps an eth_getLogs answer at 10,000 results (-32005); public RPCs cap the block range. Chunks start at
// LOG_CHUNK blocks and are halved on any such refusal.
const LOG_CHUNK = 10_000n

export const ACCOUNT = deployments.GovernanceAccount as Address
const START_BLOCK = BigInt(deployments.startBlock)
const TARGETS = {
  EvaluatorRegistry: deployments.EvaluatorRegistry as Address,
  SellerStake: deployments.SellerStake as Address,
  SeedList: deployments.SeedList as Address,
  Feedback: deployments.Feedback as Address,
}

// Role A's registry ABI is not in @nocap/shared; these are the public getters of contracts/src/EvaluatorRegistry.sol.
const registryAbi = parseAbi([
  'function governance() view returns (address)',
  'function handedOver() view returns (bool)',
  'function count() view returns (uint256)',
  'function evaluatorAt(uint256) view returns (address)',
])
const sellerStakeAbi = sellerStakeJson as Abi
const seedListAbi = seedListJson as Abi
const governedAbi = parseAbi(['function governance() view returns (address)'])
const errorAbi = [...(ALL_ERROR_ABI as unknown as Abi), ...[...sellerStakeAbi, ...seedListAbi, ...(feedbackJson as Abi)].filter((x) => x.type === 'error')] as Abi

const lower = (a: string) => a.toLowerCase()
const ACTION_NAMES = Object.fromEntries(Object.entries(TxAction).map(([k, v]) => [v, k])) as Record<number, string>

export type Tx = { hash: Hex; block: bigint; from: Address; fromRoles: string[] }
export type Role = { name: string; wallets: Address[]; grants: { signature: string; actions: string[] }[] }
export type Request = {
  txId: bigint
  status: string
  releaseTime: bigint
  requester: Address
  requesterRoles: string[]
  target: Address
  targetName: string
  operationName: string
  call: string
  requested?: Tx
  settled?: Tx // the tx that approved (COMPLETED/FAILED) or cancelled (CANCELLED) the request
  failure?: string // inner revert of a FAILED execution
}
export type Rejected = { hash: Hex; block: string; time: string; from: Address; fromRoles: string[]; call: string; reason: string }
export type Challenge = {
  id: bigint
  seller: Address
  buyer: Address
  challenger: Address
  fakeAmount: bigint
  expiresAt: bigint
  status: string
  linkTx: Hex
  linkCid: string
  disputes: { cid: string; tx: Hex }[]
  slash?: { tx: Hex; slashed: bigint; reward: bigint; burned: bigint }
}
export type Governance = {
  account: Address
  protocolVersion: string
  timeLockSec: bigint
  owner: Address
  broadcasters: Address[]
  recovery: Address
  roles: Role[]
  targets: { name: string; address: Address; governance: Address; governedByAccount: boolean; note?: string }[]
  evaluators: Address[]
  seedList: { hash: Hex; version: bigint }
  requests: Request[]
  pending: bigint[]
  chainTime: bigint
  rejected: { items: Rejected[]; error?: string }
  challenges: Challenge[]
}

/** Logs from the deployment block on, in chunks. The last chunk ends at 'latest': a load-balanced public RPC can
 *  answer getBlockNumber from a node ahead of the one serving getLogs, which then rejects a numeric toBlock. */
async function logsSince<T>(headP: Promise<bigint>, read: (from: bigint, to: bigint | 'latest') => Promise<T[]>): Promise<T[]> {
  const head = await headP
  // A range the provider refuses (too many results, too wide) is split in two; a rate limit is the pacer's job.
  const get = async (from: bigint, to: bigint | 'latest'): Promise<T[]> => {
    try {
      return await read(from, to)
    } catch (e) {
      const end = to === 'latest' ? head : to
      if (isRateLimit(e) || end <= from) throw e
      const mid = from + (end - from) / 2n
      return [...(await get(from, mid)), ...(await get(mid + 1n, to))]
    }
  }
  const ranges: [bigint, bigint | 'latest'][] = []
  for (let from = START_BLOCK; from <= head; from += LOG_CHUNK) ranges.push([from, from + LOG_CHUNK > head ? 'latest' : from + LOG_CHUNK - 1n])
  return (await Promise.all(ranges.map(([f, t]) => get(f, t)))).flat()
}

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

function formatArg(v: unknown): string {
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return `[${v.length} item${v.length === 1 ? '' : 's'}]`
  return JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))
}

/** Decode a call from the signature the account itself registered (getFunctionSchema), not from a local ABI. */
function describeCall(signature: string, params: Hex): string {
  try {
    const item = parseAbiItem(`function ${signature}`) as AbiFunction
    const args = decodeAbiParameters(item.inputs, params)
    return `${item.name}(${args.map(formatArg).join(', ')})`
  } catch {
    return `${signature} [undecoded params ${params.slice(0, 18)}…]`
  }
}

export async function readGovernance(): Promise<Governance> {
  const account = ACCOUNT
  // On a throttled RPC each round trip can take seconds, so everything that doesn't need the account's roles and
  // schemas starts now, alongside them. (The no-op catches only stop an early failure above from leaving these
  // rejections unhandled; each is still awaited below.)
  const headP = client.getBlockNumber()
  const txLogsP = logsSince(headP, (fromBlock, toBlock) => client.getLogs({ address: account, events: ENGINE_BLOX_EVENTS_ABI, fromBlock, toBlock }))
  const othersP = Promise.all([
    readTargets(account),
    readEvaluators(),
    Promise.all([
      client.readContract({ address: TARGETS.SeedList, abi: seedListAbi, functionName: 'seedListHash' }),
      client.readContract({ address: TARGETS.SeedList, abi: seedListAbi, functionName: 'version' }),
    ]).then(([hash, version]) => ({ hash: hash as Hex, version: BigInt(version as bigint) })),
    readChallenges(headP),
    client.getBlock(),
  ])
  for (const p of [headP, txLogsP, othersP]) p.catch(() => {})
  // The account's views are role-gated by msg.sender. eth_call lets any observer read as the (public) owner address.
  const owner = await client.readContract({ address: account, abi: basicAccountAbi, functionName: 'owner' }) as Address
  const read = <T>(functionName: string, args: unknown[] = []) =>
    client.readContract({ address: account, abi: basicAccountAbi, functionName, args, account: owner }) as Promise<T>

  const [protocolVersion, timeLockSec, broadcasters, recovery, roleHashes, pending, supported] = await Promise.all([
    read<string>('protocolVersion'),
    read<bigint>('getTimeLockPeriodSec'),
    read<Address[]>('getBroadcasters'),
    read<Address>('getRecovery'),
    read<Hex[]>('getSupportedRoles'),
    read<bigint[]>('getPendingTransactions'),
    read<Hex[]>('getSupportedFunctions'),
  ])
  const schemas = new Map<string, { functionSignature: string; operationName: string }>()
  await Promise.all(supported.map(async (s) => schemas.set(lower(s), await read('getFunctionSchema', [s]))))

  const roles: Role[] = await Promise.all(
    roleHashes.map(async (h) => {
      const [[name], wallets, perms] = await Promise.all([
        read<[string]>('getRole', [h]),
        read<Address[]>('getAuthorizedWallets', [h]),
        read<{ functionSelector: Hex; grantedActionsBitmap: number }[]>('getActiveRolePermissions', [h]),
      ])
      const grants = perms.map((p) => ({
        signature: schemas.get(lower(p.functionSelector))?.functionSignature ?? p.functionSelector,
        actions: Object.keys(ACTION_NAMES).map(Number).filter((a) => (Number(p.grantedActionsBitmap) >> a) & 1).map((a) => ACTION_NAMES[a]),
      }))
      return { name, wallets, grants }
    }),
  )
  const rolesOf = (a: string) => roles.filter((r) => r.wallets.some((w) => lower(w) === lower(a))).map((r) => r.name)
  const nameOf = (a: string) =>
    lower(a) === lower(account) ? 'Governed account (self)' : Object.entries(TARGETS).find(([, t]) => lower(t) === lower(a))?.[0] ?? a

  // Ledger + the logs that carry each record's tx hashes.
  const txLogs = await txLogsP
  const maxId = txLogs.reduce((m, l) => (l.args.txId! > m ? l.args.txId! : m), 0n)
  const records = maxId === 0n ? [] : await read<{
    txId: bigint; releaseTime: bigint; status: number
    params: { requester: Address; target: Address; executionSelector: Hex; executionParams: Hex; operationType: Hex }
  }[]>('getTransactionHistory', [1n, maxId])

  const senders = new Map<Hex, Address>()
  await Promise.all([...new Set(txLogs.map((l) => l.transactionHash!))].map(async (h) => senders.set(h, (await client.getTransaction({ hash: h })).from)))
  const txOf = (l: (typeof txLogs)[number]): Tx => {
    const from = senders.get(l.transactionHash!)!
    return { hash: l.transactionHash!, block: l.blockNumber!, from, fromRoles: rolesOf(from) }
  }

  const requests: Request[] = records.map((r) => {
    const mine = txLogs.filter((l) => l.args.txId === r.txId)
    const requested = mine.find((l) => l.eventName === 'TransactionEvent' && l.args.status === 1)
    const settled = mine.find((l) => l.eventName === 'TransactionEvent' && [4, 5, 6].includes(l.args.status!))
    const result = mine.find((l) => l.eventName === 'TxExecutionResult')
    const schema = schemas.get(lower(r.params.executionSelector))
    const failure = r.status === 6 && result?.eventName === 'TxExecutionResult' ? decodeRevert(result.args.result!, errorAbi)?.message ?? 'reverted without data' : undefined
    return {
      txId: r.txId,
      status: TX_STATUS_NAMES[r.status] ?? String(r.status),
      releaseTime: r.releaseTime,
      requester: r.params.requester,
      requesterRoles: rolesOf(r.params.requester),
      target: r.params.target,
      targetName: nameOf(r.params.target),
      operationName: schema?.operationName ?? r.params.operationType,
      call: schema ? describeCall(schema.functionSignature, r.params.executionParams) : `${r.params.executionSelector}(…)`,
      requested: requested && txOf(requested),
      settled: settled && txOf(settled),
      failure,
    }
  }).reverse()

  const [[targets, evaluators, seedList, challenges, block], rejected] = await Promise.all([
    othersP,
    readRejected(account, schemas, rolesOf, nameOf),
  ])

  return {
    account, protocolVersion, timeLockSec, owner, broadcasters, recovery, roles, targets, evaluators, seedList,
    requests, pending, chainTime: block.timestamp, rejected, challenges,
  }
}

async function readTargets(account: Address) {
  return Promise.all(
    Object.entries(TARGETS).map(async ([name, address]) => {
      const governance = await client.readContract({ address, abi: governedAbi, functionName: 'governance' })
      const governedByAccount = lower(governance) === lower(account)
      let note: string | undefined
      if (name === 'EvaluatorRegistry') {
        const handedOver = await client.readContract({ address, abi: registryAbi, functionName: 'handedOver' })
        note = handedOver ? 'one-shot handOverGovernance done' : 'handOverGovernance not called yet: the interim deployer still governs (TRD 9.5 gap)'
      }
      return { name, address, governance, governedByAccount, note }
    }),
  )
}

async function readEvaluators(): Promise<Address[]> {
  const n = await client.readContract({ address: TARGETS.EvaluatorRegistry, abi: registryAbi, functionName: 'count' })
  return Promise.all(Array.from({ length: Number(n) }, (_, i) => client.readContract({ address: TARGETS.EvaluatorRegistry, abi: registryAbi, functionName: 'evaluatorAt', args: [BigInt(i)] })))
}

const CHALLENGE_STATUS = ['None', 'Open', 'Executed', 'Expired'] // SellerStake.ChallengeStatus

async function readChallenges(headP: Promise<bigint>): Promise<Challenge[]> {
  const logs = await logsSince(headP, (fromBlock, toBlock) =>
    client.getLogs({
      address: TARGETS.SellerStake,
      events: sellerStakeAbi.filter((x) => x.type === 'event' && ['LinkSubmitted', 'SlashDisputed', 'SlashExecuted'].includes(x.name)),
      fromBlock,
      toBlock,
    }),
  )
  const links = logs.filter((l) => l.eventName === 'LinkSubmitted')
  return Promise.all(
    links.map(async (l) => {
      const args = l.args as { id: bigint; evidenceCid: string }
      const c = await client.readContract({ address: TARGETS.SellerStake, abi: sellerStakeAbi, functionName: 'challenges', args: [args.id] })
      const [seller, buyer, challenger, fakeAmount, , expiresAt, status] = c as unknown as [Address, Address, Address, bigint, bigint, bigint, number]
      const mine = logs.filter((x) => (x.args as { id?: bigint }).id === args.id)
      const slash = mine.find((x) => x.eventName === 'SlashExecuted')
      const s = slash?.args as { slashed: bigint; reward: bigint; burned: bigint } | undefined
      return {
        id: args.id, seller, buyer, challenger, fakeAmount, expiresAt: BigInt(expiresAt),
        status: CHALLENGE_STATUS[status] ?? String(status),
        linkTx: l.transactionHash!, linkCid: args.evidenceCid,
        disputes: mine.filter((x) => x.eventName === 'SlashDisputed').map((x) => ({ cid: (x.args as { evidenceCid: string }).evidenceCid, tx: x.transactionHash! })),
        slash: slash && s ? { tx: slash.transactionHash!, ...s } : undefined,
      }
    }),
  )
}

/**
 * Blockscout's keyless API allows about 10 requests per 10 minutes per IP, so the view makes one request and caches
 * it for a minute ('minutes' profile): a new rejected attempt shows up within about a minute.
 */
async function blockscout<T>(path: string): Promise<T> {
  'use cache'
  cacheLife('minutes')
  const r = await fetch(`${BLOCKSCOUT}${path}`)
  if (!r.ok) throw new Error(`Blockscout ${r.status}${r.status === 429 ? ' (rate limit; retry in a few minutes)' : ''}`)
  return (await r.json()) as T
}

type BlockscoutTx = {
  hash: Hex
  block_number: number
  timestamp: string
  from: { hash: Address }
  raw_input: Hex
  status: 'ok' | 'error' | null
  result: string
  // { raw } when the indexer can't decode the revert, { method_call, parameters } when it can.
  revert_reason: { raw?: Hex; method_call?: string; parameters?: { value: unknown }[] } | null
}

/**
 * Reverted transactions sent to the account (an early or wrong-role approval, a request by a role without the grant).
 * A revert leaves no log or ledger record, so the indexer lists them (its latest 50 incoming transactions, one
 * request); the call is decoded here with the account ABI and the revert data with the Bloxchain and NoCap errors.
 */
async function readRejected(
  account: Address,
  schemas: Map<string, { functionSignature: string }>,
  rolesOf: (a: string) => string[],
  nameOf: (a: string) => string,
): Promise<{ items: Rejected[]; error?: string }> {
  try {
    const { items } = await blockscout<{ items: BlockscoutTx[] }>(`/api/v2/addresses/${account}/transactions?filter=to`)
    return {
      items: items
        .filter((t) => t.status === 'error')
        .map((t) => {
          const rr = t.revert_reason
          const reason =
            (rr?.raw && decodeRevert(rr.raw, errorAbi)?.message) ||
            (rr?.method_call && `${rr.method_call.split('(')[0]}(${(rr.parameters ?? []).map((p) => formatArg(p.value)).join(', ')})`) ||
            t.result ||
            'reverted'
          return {
            hash: t.hash, block: String(t.block_number), time: t.timestamp.replace(/\.0+Z$/, 'Z'),
            from: t.from.hash, fromRoles: rolesOf(t.from.hash), call: describeInput(t.raw_input, schemas, nameOf), reason,
          }
        }),
    }
  } catch (e) {
    return { items: [], error: (e as Error).message.split('\n')[0] }
  }
}

/** Decode a call to the account with its ABI; a time-locked request also shows its inner call. */
function describeInput(input: Hex, schemas: Map<string, { functionSignature: string }>, nameOf: (a: string) => string): string {
  const sigOf = (selector: string) => schemas.get(lower(selector))?.functionSignature
  try {
    const { functionName, args = [] } = decodeFunctionData({ abi: basicAccountAbi, data: input })
    if (functionName === 'executeWithTimeLock') {
      const [target, , selector, params] = args as [Address, bigint, Hex, Hex]
      const sig = sigOf(selector)
      return `executeWithTimeLock → ${nameOf(target)}.${sig ? describeCall(sig, params) : selector}`
    }
    return `${functionName}(${args.map(formatArg).join(', ')})`
  } catch {
    return input.slice(0, 10)
  }
}
