/**
 * Writes test/fixtures/prd7-statement.json: a TEST FIXTURE, never real data. It is the statement B's auditor
 * produces for D's PRD 7 scenario manifest, replayed exactly as services/auditor/test/manifest.test.ts does
 * ($100 claimed → $2 real), with synthetic addresses and tx hashes. Added on top, so the reputation view has
 * something to show: one ERC-8004 feedback entry per settled job from its buyer, one entry for a job the
 * client never paid (ignored), and one governance override (TRD 3.6, 8).
 *
 * Signed with a throwaway key derived from a public string: it is NOT the NoCap auditor.
 * Used only by the dashboard tests and the dev-only /dev/statement-preview route.
 *
 *   pnpm --filter @nocap/dashboard fixture
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { keccak256, stringToBytes, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { audit, finalize } from '../../../services/auditor/src/audit.ts'
import type { AuditConfig, ChainData, Feedback, HubList, Job, SeedList, Transfer } from '../../../services/auditor/src/types.ts'

const FIXTURE_KEY = keccak256(stringToBytes('nocap dashboard test fixture: not the auditor, never used on chain'))

interface Wallet { id: string; kind: string; hdIndex?: number; hubType?: string; count?: number }
interface Step { do: string; from?: string; to?: string; usd?: number; buyer?: string; seller?: string; count?: number; confirm?: boolean; outage?: boolean }
interface Manifest { expected: { seller: string }; wallets: Wallet[]; steps: Step[] }

const manifest: Manifest = JSON.parse(readFileSync(new URL('../../../services/agents/scenarios/manifest.json', import.meta.url), 'utf8'))

// --- the replay in services/auditor/test/manifest.test.ts, unchanged in substance ---
const USD = 1_000_000n
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address
const ZERO = addr(0)
const ESCROW = addr(0xe5c0)
const wallets = new Map<string, Address[]>()
let fresh = 0x4000
for (const w of manifest.wallets) wallets.set(w.id, w.hdIndex !== undefined ? [addr(0x3000 + w.hdIndex)] : Array.from({ length: w.count ?? 1 }, () => addr(++fresh)))
const one = (id: string) => wallets.get(id)![0]

function replay(): ChainData {
  let block = 100, time = 1_780_000_000, txn = 0
  const transfers: Transfer[] = []
  const jobs: Job[] = []
  const tx = (): Hex => {
    block += 1
    time += 12
    return `0x${(++txn).toString(16).padStart(64, '0')}`
  }
  const pay = (asset: Transfer['asset'], from: Address, to: Address, amount: bigint, hash = tx()) => transfers.push({ asset, from, to, amount, tx: hash, block, index: 0, time })
  for (const s of manifest.steps) {
    if (s.do === 'gas') for (const [id, as] of wallets) if (id !== s.from) for (const a of as) pay('native', one(s.from!), a, 10n ** 16n)
    if (s.do === 'mint') pay('token', ZERO, one(s.to!), BigInt(s.usd!) * USD)
    if (s.do === 'transfer') for (const to of wallets.get(s.to!)!) pay('token', one(s.from!), to, BigInt(s.usd!) * USD)
    if (s.do === 'jobs') {
      for (const buyer of wallets.get(s.buyer!)!) {
        for (let i = 0; i < s.count!; i++) {
          const seller = one(s.seller!)
          const fundTx = tx()
          const fund = { block, time }
          pay('token', buyer, ESCROW, USD, fundTx)
          const settleTx = tx()
          const state = s.outage ? 'Rejected' : 'Completed'
          pay('token', ESCROW, state === 'Completed' ? seller : buyer, USD, settleTx)
          jobs.push({ jobId: jobs.length + 1, buyer, seller, amount: USD, state, fundTx, fundBlock: fund.block, fundTime: fund.time, settleTx, confirmedByBuyer: state === 'Completed' ? s.confirm : undefined })
        }
      }
    }
  }
  return { chainId: 11155111, fromBlock: 100, toBlock: block, asOf: time, jobs, transfers, accounts: {}, declared: {}, ensNames: {}, agentIds: {}, feedback: [], overrides: [] }
}

const hubList: HubList = {
  version: 1,
  hubs: [
    { address: ZERO, type: 'mint', name: 'token mint' },
    { address: ESCROW, type: 'escrow', name: 'NoCap escrow' },
    ...manifest.wallets.filter((w) => w.hubType).map((w) => ({ address: one(w.id), type: w.hubType!, name: w.id })),
  ],
}
const seedList: SeedList = { version: 1, sellers: manifest.wallets.filter((w) => w.kind === 'seed-seller').map((w) => one(w.id)) }
const config: AuditConfig = JSON.parse(readFileSync(new URL('../../../config/audit-config.json', import.meta.url), 'utf8'))
const seller = one(manifest.expected.seller)

// --- additions for the reputation view ---
const data = replay()
data.ensNames[seller] = 'weatherbot.nocap.eth'
data.agentIds[seller] = ['1']
let n = 0
const fb = (client: Address, jobId: number): Feedback => ({
  agentId: '1', client, value: 100n, valueDecimals: 0, tag1: 'outcome', tag2: `job-${jobId}`, tx: `0x${(0xf000 + ++n).toString(16).padStart(64, '0')}`, block: data.toBlock, index: n,
})
const settled = data.jobs.filter((j) => j.seller === seller && (j.state === 'Completed' || j.state === 'Rejected'))
data.feedback = [...settled.map((j) => fb(j.buyer, j.jobId)), fb(one('rival'), settled[0].jobId)]
const overridden = settled.find((j) => j.state === 'Rejected')!
data.overrides = [{ jobId: overridden.jobId, outcome: 'completed', tx: `0x${'0f'.repeat(32)}`, block: data.toBlock, index: 0 }]

const statement = finalize(audit({ seller, data, hubList, seedList, config, auditorVersion: 'git:fixture', decimals: 6 }), '2026-12-06T00:00:00.000Z')
statement.auditorSignature = await privateKeyToAccount(FIXTURE_KEY).signMessage({ message: { raw: statement.statementHash } })

const out = new URL('../test/fixtures/prd7-statement.json', import.meta.url)
const fixture = {
  _note: 'TEST FIXTURE, not real data: synthetic addresses and tx hashes from D\'s PRD 7 manifest replay; signed by a throwaway key, not the NoCap auditor. Regenerate with `pnpm --filter @nocap/dashboard fixture`.',
  signer: privateKeyToAccount(FIXTURE_KEY).address,
  hubList,
  seedList,
  statement,
}
writeFileSync(out, JSON.stringify(fixture, null, 2) + '\n')
console.log(`written ${out.pathname}: claimed ${statement.totals.claimed} → real ${statement.totals.real}`)
