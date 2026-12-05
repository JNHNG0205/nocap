import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

type Wallet = { id: string; kind: string; count?: number; label?: string; line?: string; usd?: number; usdcFrom?: string | null; gasFrom?: string; scenario?: number; asBuyerOfWeatherbot?: { usd: number; label: string } }
type Step = { do: string; from?: string; to?: string; usd?: number; buyer?: string; seller?: string; count?: number; confirm?: boolean; outage?: boolean; scenario?: number }
const m = JSON.parse(readFileSync(new URL('../scenarios/manifest.json', import.meta.url), 'utf8')) as {
  priceUsd: number
  expected: { totals: Record<string, number>; independentBuyers: number }
  wallets: Wallet[]
  steps: Step[]
}
const wallet = (id: string) => m.wallets.find((w) => w.id === id) ?? assert.fail(`unknown wallet ${id}`)
const copies = (id: string) => wallet(id).count ?? 1

test('WeatherBot jobs in the steps reproduce the PRD 7 statement', () => {
  const totals: Record<string, number> = { claimed: 0, refunded: 0, selfPaid: 0, swapped: 0, unverified: 0, real: 0 }
  const independents = new Set<string>()
  for (const s of m.steps.filter((s) => s.do === 'jobs' && s.seller === 'weatherbot')) {
    const usd = s.count! * copies(s.buyer!) * m.priceUsd
    totals.claimed += usd
    if (s.outage) {
      totals.refunded += usd // evaluation fails (scenario 8)
      continue
    }
    const b = wallet(s.buyer!)
    const label = b.label ?? b.asBuyerOfWeatherbot?.label
    const line = s.buyer === 'newsbot' ? 'swapped' : label === 'linked' ? 'selfPaid' : label === 'unknown' ? 'unverified' : 'real'
    totals[line] += usd
    if (label === 'independent') independents.add(s.buyer!)
  }
  assert.deepEqual(totals, m.expected.totals)
  assert.equal(independents.size, m.expected.independentBuyers)
})

test('per-wallet usd in `wallets` matches the steps', () => {
  for (const w of m.wallets.filter((w) => w.kind === 'buyer')) {
    const jobs = m.steps.filter((s) => s.do === 'jobs' && s.buyer === w.id && s.seller === 'weatherbot')
    assert.equal(jobs.reduce((a, s) => a + s.count! * m.priceUsd, 0), w.usd, w.id)
  }
})

test('every wallet spends exactly the USDC it receives, from its declared source', () => {
  const bal = new Map<string, number>()
  const add = (id: string, usd: number) => bal.set(id, (bal.get(id) ?? 0) + usd)
  for (const s of m.steps) {
    if (s.do === 'mint') {
      assert.equal(wallet(s.to!).usdcFrom, 'mint', `${s.to} is minted to`)
      add(s.to!, s.usd!)
    }
    if (s.do === 'transfer') {
      assert.equal(wallet(s.to!).usdcFrom, s.from, `${s.to} funded only from its usdcFrom`)
      add(s.from!, -s.usd! * copies(s.to!))
      add(s.to!, s.usd!) // per copy
    }
    if (s.do === 'jobs') {
      add(s.buyer!, -s.count! * m.priceUsd)
    }
  }
  for (const [id, b] of bal) assert.equal(b, 0, `${id} ends with ${b}`)
})

test('every wallet takes gas from the faucet only; seed history precedes WeatherBot jobs', () => {
  for (const w of m.wallets) if (w.id !== 'gas-faucet') assert.equal(w.gasFrom, 'gas-faucet', w.id)
  for (const buyer of ['s1-buyer', 's6-buyer']) {
    const idx = (seller: string) => m.steps.findIndex((s) => s.do === 'jobs' && s.buyer === buyer && s.seller === seller)
    for (const seed of ['seed-1', 'seed-2', 'seed-3']) assert.ok(idx(seed) >= 0 && idx(seed) < idx('weatherbot'), `${buyer} ${seed}`)
  }
  const i = (buyer: string) => m.steps.findIndex((s) => s.do === 'jobs' && s.scenario === 4 && s.buyer === buyer)
  assert.ok(i('newsbot') < i('weatherbot'), 'NewsBot buys before WeatherBot buys back')
})
