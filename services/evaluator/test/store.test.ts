import { afterEach, describe, expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Hex } from 'viem'
import { openStore } from '../src/store.js'
import { loadConfig } from '../src/config.js'
import { makeJob } from './fixture.js'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
const tmpDb = () => {
  const d = mkdtempSync(join(tmpdir(), 'evstore-'))
  dirs.push(d)
  return join(d, 'e.sqlite')
}
const TX = ('0x' + 'cd'.repeat(32)) as Hex

describe('store (§8.7)', () => {
  test('upsertJob / getJob round-trip; availability defaults to pending', () => {
    const s = openStore(':memory:')
    const { job } = makeJob()
    expect(s.getJob(job)).toBeNull()
    s.upsertJob(job)
    expect(s.getJob(job)).toEqual({ ...job, availability: 'pending', verdictTx: null })
    s.setAvailability(job, 'ok')
    s.upsertJob({ ...job, state: 4 })
    expect(s.getJob(job)).toMatchObject({ state: 4, availability: 'ok' })
  })
  test('setState changes only the state: the job leaves openJobs, other fields stay', () => {
    const s = openStore(':memory:')
    const { job } = makeJob()
    s.upsertJob(job)
    s.setAvailability(job, 'ok')
    s.setState(job, 4)
    expect(s.getJob(job)).toEqual({ ...job, state: 4, availability: 'ok', verdictTx: null })
    expect(s.openJobs(job.chainId)).toEqual([])
  })
  test('escrow lookup is case-insensitive', () => {
    const s = openStore(':memory:')
    const { job } = makeJob()
    s.upsertJob({ ...job, escrow: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed' })
    expect(s.getJob({ ...job, escrow: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed' })).not.toBeNull()
  })
  test('putReveal then getReveal round-trips a non-ASCII deliverable', () => {
    const s = openStore(':memory:')
    const { job, reveal } = makeJob('{"tempC":1,"city":"東京 ☀️ 🌧 Ω"}')
    s.upsertJob(job)
    expect(s.getReveal(job)).toBeNull()
    expect(s.putReveal(job, reveal)).toBe(true)
    expect(s.getReveal(job)).toEqual(reveal)
    expect(s.putReveal(job, { ...reveal, request: 'other' })).toBe(false) // first valid reveal wins
    expect(s.getReveal(job)).toEqual(reveal)
  })
  test('markDecided records the tx and final state; purges deliverable, eph_priv and request', () => {
    const path = tmpDb()
    const s = openStore(path)
    const { job, reveal } = makeJob()
    s.upsertJob(job)
    s.putReveal(job, reveal)
    s.markDecided(job, TX, 4)
    expect(s.getJob(job)?.verdictTx).toBe(TX)
    expect(s.getJob(job)?.state).toBe(4)
    expect(s.getReveal(job)).toBeNull()
    const raw = new DatabaseSync(path)
    const row = raw.prepare('SELECT deliverable, eph_priv, request FROM reveals').get()
    raw.close()
    expect(row).toEqual({ deliverable: null, eph_priv: null, request: null })
  })
  test('purgeReveal purges plaintext without a verdict tx; a new reveal is not stored afterwards', () => {
    const path = tmpDb()
    const s = openStore(path)
    const { job, reveal } = makeJob()
    s.upsertJob(job)
    s.putReveal(job, reveal)
    s.purgeReveal(job)
    expect(s.getJob(job)?.verdictTx).toBeNull()
    expect(s.getReveal(job)).toBeNull()
    expect(s.putReveal(job, reveal)).toBe(false)
    const raw = new DatabaseSync(path)
    const row = raw.prepare('SELECT deliverable, eph_priv, request FROM reveals').get()
    raw.close()
    expect(row).toEqual({ deliverable: null, eph_priv: null, request: null })
  })
  test('openJobs: only UnderEvaluation, undecided, on that chain', () => {
    const s = openStore(':memory:')
    const a = makeJob().job
    const b = { ...a, jobId: 8n }
    const c = { ...a, jobId: 9n, state: 4 }
    const d = { ...a, jobId: 10n, chainId: 1n }
    for (const j of [a, b, c, d]) s.upsertJob(j)
    s.markDecided(b, TX, 4)
    expect(s.openJobs(11155111n).map((j) => j.jobId)).toEqual([7n])
  })
  test('cursors persist across reopen', () => {
    const path = tmpDb()
    let s = openStore(path)
    expect(s.getCursor(11155111n)).toBeNull()
    s.setCursor(11155111n, 123n)
    s.close()
    s = openStore(path)
    expect(s.getCursor(11155111n)).toBe(123n)
    s.close()
  })
})

describe('loadConfig (§8.9)', () => {
  const K1 = '0x' + '01'.repeat(32)
  const K2 = '0x' + '02'.repeat(32)
  const base = { EVALUATOR_MAIN_KEY: K1, EVALUATOR_BACKUP_KEY: K2, GIT_COMMIT: 'abc123' }

  test('defaults', () => {
    const c = loadConfig(base)
    expect(c).toMatchObject({
      mainKey: K1,
      backupKey: K2,
      model: 'claude-haiku-5-5',
      port: 8787,
      dbPath: './evaluator.sqlite',
      codeRef: 'git:abc123',
      chains: [],
    })
  })
  test('throws when EVALUATOR_MAIN_KEY === EVALUATOR_BACKUP_KEY', () => {
    expect(() => loadConfig({ ...base, EVALUATOR_BACKUP_KEY: K1 })).toThrow(/differ/)
    expect(() => loadConfig({ ...base, EVALUATOR_BACKUP_KEY: K1.toUpperCase().replace('0X', '0x') })).toThrow(/differ/)
  })
  test('throws when a key is missing or malformed', () => {
    expect(() => loadConfig({ ...base, EVALUATOR_MAIN_KEY: undefined })).toThrow(/EVALUATOR_MAIN_KEY/)
    expect(() => loadConfig({ ...base, EVALUATOR_BACKUP_KEY: '0x1234' })).toThrow(/EVALUATOR_BACKUP_KEY/)
  })
  test('chains enabled by escrow; sepolia needs an RPC URL; margins default 60/180', () => {
    const esc = '0x00000000000000000000000000000000000e5c40'
    expect(() => loadConfig({ ...base, SEPOLIA_ESCROW: esc, SEPOLIA_START_BLOCK: '5' })).toThrow(/SEPOLIA_RPC_URL/)
    const c = loadConfig({
      ...base,
      SEPOLIA_ESCROW: esc,
      SEPOLIA_START_BLOCK: '5',
      SEPOLIA_RPC_URL: 'http://rpc',
      TACHI_ESCROW: esc,
      TACHI_START_HEIGHT: '9',
    })
    expect(c.chains).toEqual([
      { name: 'sepolia', rpcUrl: 'http://rpc', escrow: esc, startBlock: 5n, marginSec: 60n },
      { name: 'tachi-signet', rpcUrl: 'https://rpc-signet.tachibtc.com', escrow: esc, startBlock: 9n, marginSec: 180n },
    ])
  })
})
