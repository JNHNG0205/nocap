// The statement checks and line grouping the seller page shows (TRD 6.6–6.8, 11), run on the PRD 7 test
// fixture (scripts/fixture-statement.mts): B's auditor output for D's manifest, synthetic data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CID } from 'multiformats/cid'
import * as raw from 'multiformats/codecs/raw'
import { sha256 } from 'multiformats/hashes/sha2'
import type { Statement } from '@nocap/shared/statement'
import { cidFromAuditLink, cidMatchesBytes, matchingHubList, statementLines, verifyStatement, type HubList } from '../src/lib/statement'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/prd7-statement.json', import.meta.url), 'utf8')) as {
  signer: string
  hubList: HubList
  statement: Statement
}
const repoHubList = JSON.parse(readFileSync(new URL('../../../config/hub-list.json', import.meta.url), 'utf8')) as HubList
const clone = (): Statement => structuredClone(fixture.statement)
const round = (x: number) => Math.round(x * 1e6) / 1e6

test('fixture is the PRD 7 statement: $100 claimed, $2 real', () => {
  assert.deepEqual(fixture.statement.totals, { claimed: 100, refunded: 2, selfPaid: 40, swapped: 10, unverified: 46, real: 2, pending: 0 })
})

test('hash recomputes and the signature recovers to the signer', async () => {
  const v = await verifyStatement(fixture.statement)
  assert.equal(v.hashMatches, true)
  assert.equal(v.signer, fixture.signer)
})

test('any change to hashed content breaks the hash; generatedAt does not', async () => {
  const s = clone()
  s.buyers[0].amount += 1
  assert.equal((await verifyStatement(s)).hashMatches, false)
  const t = clone()
  t.totals.real = 3
  assert.equal((await verifyStatement(t)).hashMatches, false)
  const u = clone()
  u.generatedAt = '2030-01-01T00:00:00.000Z'
  assert.equal((await verifyStatement(u)).hashMatches, true)
})

test('a swapped hash no longer matches its signature', async () => {
  const s = clone()
  s.statementHash = `0x${'11'.repeat(32)}`
  const v = await verifyStatement(s)
  assert.equal(v.hashMatches, false)
  assert.notEqual(v.signer, fixture.signer)
})

test('every line is fully accounted for by the buyers behind it', () => {
  const lines = statementLines(fixture.statement)
  for (const l of lines) {
    const total = round(l.buyers.reduce((a, x) => a + x.amount, 0) + (l.unattributed?.amount ?? 0))
    assert.equal(total, l.amount, l.key)
  }
  const by = Object.fromEntries(lines.map((l) => [l.key, l]))
  assert.ok(by.real.buyers.every((x) => x.buyer.label === 'independent'))
  assert.ok(by.selfPaid.buyers.every((x) => x.buyer.linkType === 'self-paid' && x.buyer.evidence.length > 0))
  assert.ok(by.swapped.buyers.every((x) => x.buyer.linkType === 'swapped' && x.buyer.evidence.length > 0))
  assert.equal(by.real.buyers.length, fixture.statement.independentBuyers)
})

test('real revenue cut by the net-inflow check shows as an unattributed unverified amount', () => {
  const s = clone()
  s.totals.real -= 1
  s.totals.unverified += 1
  const unverified = statementLines(s).find((l) => l.key === 'unverified')!
  assert.equal(unverified.unattributed?.amount, 1)
})

test('audit-link CID: parsed, and checked against the bytes the auditor pins (CIDv1 raw sha2-256)', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(fixture.statement, null, 2) + '\n')
  const cid = CID.createV1(raw.code, await sha256.digest(bytes)).toString()
  assert.equal(cidFromAuditLink(`ipfs://${cid}`), cid)
  assert.equal(cidFromAuditLink(cid), cid)
  assert.equal(cidFromAuditLink('https://example.com/x'), null)
  assert.equal(cidFromAuditLink(null), null)
  assert.equal(cidMatchesBytes(cid, bytes), true)
  assert.equal(cidMatchesBytes(cid, bytes.slice(1)), false)
})

test('hub types are shown only from a hub list whose hash the statement names', () => {
  assert.equal(matchingHubList(fixture.statement, fixture.hubList), fixture.hubList)
  assert.equal(matchingHubList(fixture.statement, repoHubList), null)
})
