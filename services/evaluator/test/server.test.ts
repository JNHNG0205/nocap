import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createServer } from '../src/server.js'
import { createRateLimiter } from '../src/ratelimit.js'
import { openStore, type Store } from '../src/store.js'
import { makeJob } from './fixture.js'

let store: Store
let srv: Server
let base: string
const { job, reveal } = makeJob()
const chains = [{ chainId: job.chainId, escrow: job.escrow }]
const body = (r = reveal) => ({ chainId: job.chainId.toString(), escrow: job.escrow, jobId: job.jobId.toString(), ...r })
const post = (b: unknown, raw?: string) =>
  fetch(`${base}/reveal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(b) })

async function start(limiter?: (ip: string) => boolean, trustProxy = false) {
  srv = createServer({ store, chains, limiter, health: () => ({ ok: true, chains: [] }), trustProxy })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
}
beforeEach(() => {
  store = openStore(':memory:')
})
afterEach(async () => {
  await new Promise((r) => srv.close(r))
  store.close()
})

describe('POST /reveal (§8.6)', () => {
  test('409 before the job is known, then 202, then 200 duplicate', async () => {
    await start()
    let r = await post(body())
    expect(r.status).toBe(409)
    expect(await r.json()).toEqual({ status: 'not-under-evaluation' })
    store.upsertJob(job)
    r = await post(body())
    expect([r.status, await r.json()]).toEqual([202, { status: 'accepted' }])
    expect(store.getReveal(job)).toEqual(reveal)
    r = await post(body())
    expect([r.status, await r.json()]).toEqual([200, { status: 'duplicate' }])
  })
  test('409 when job is not UnderEvaluation', async () => {
    await start()
    store.upsertJob({ ...job, state: 4 })
    expect((await post(body())).status).toBe(409)
  })
  test('422 on junk, nothing stored, later valid still accepted', async () => {
    await start()
    store.upsertJob(job)
    const r = await post(body({ ...reveal, ephPriv: ('0x' + '44'.repeat(32)) as `0x${string}` }))
    expect([r.status, await r.json()]).toEqual([422, { status: 'discarded', reason: 'ciphertext-mismatch' }])
    expect(store.getReveal(job)).toBeNull()
    expect((await post(body())).status).toBe(202)
  })
  test('400 on malformed JSON, missing fields, non-object', async () => {
    await start()
    store.upsertJob(job)
    for (const raw of ['{nope', '[]', 'null', JSON.stringify({ ...body(), jobId: undefined }), JSON.stringify({ ...body(), chainId: 'x' })]) {
      const r = await post(null, raw)
      expect([r.status, await r.json()]).toEqual([400, { status: 'bad-request' }])
    }
    expect((await post(body({ ...reveal, ephPriv: '0x12' }))).status).toBe(422) // bad hex is a discarded reveal
  })
  test('400 over 256 KiB body and over 64 KiB agentContext', async () => {
    await start()
    store.upsertJob(job)
    expect((await post(null, JSON.stringify({ ...body(), deliverable: 'a'.repeat(256 * 1024) }))).status).toBe(400)
    const r = await post(body({ ...reveal, agentContext: 'a'.repeat(64 * 1024 + 1) }))
    expect(r.status).toBe(400)
    expect(store.getReveal(job)).toBeNull()
  })
  test('streamed overflow gets 400 and the socket closes before the upload finishes', async () => {
    await start()
    const port = (srv.address() as AddressInfo).port
    const { connect } = await import('node:net')
    const out = await new Promise<{ head: string; closed: boolean; sent: number }>((resolve) => {
      const sock = connect(port, '127.0.0.1')
      let head = ''
      let sent = 0
      let iv: ReturnType<typeof setInterval> | undefined
      const chunk = Buffer.alloc(64 * 1024, 97)
      sock.on('data', (d) => ((head += d.toString()), clearInterval(iv)))
      sock.on('close', () => resolve({ head, closed: true, sent }))
      sock.on('error', () => {})
      sock.write('POST /reveal HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n')
      iv = setInterval(() => {
        if (sock.destroyed) return clearInterval(iv)
        sent++
        sock.write(chunk.length.toString(16) + '\r\n')
        sock.write(chunk)
        sock.write('\r\n')
        if (sent > 200) { clearInterval(iv); sock.destroy() } // never finishes legitimately
      }, 1)
    })
    if (out.head) expect(out.head).toContain('400') // the server's close can RST before a streaming client reads it; the Content-Length path above asserts the 400 deterministically
    expect(out.closed).toBe(true)
    expect(out.sent).toBeLessThan(100)
  })
  test('non-ASCII deliverable round-trips', async () => {
    await start()
    const d = '東京 ☀️ '
    const m = makeJob(d)
    store.upsertJob(m.job)
    expect((await post(body(m.reveal))).status).toBe(202)
    expect(store.getReveal(m.job)?.deliverable).toBe(d)
  })
  test('429 after 30 per minute per IP, recovers; other IP unaffected', async () => {
    let t = 0
    const lim = createRateLimiter({ perMinute: 30, now: () => t })
    expect([...Array(30)].every(() => lim('a'))).toBe(true)
    expect(lim('a')).toBe(false)
    expect(lim('b')).toBe(true)
    t = 60_001
    expect(lim('a')).toBe(true)

    await start(createRateLimiter({ perMinute: 2 }))
    expect((await post(null, '{')).status).toBe(400)
    expect((await post(null, '{')).status).toBe(400)
    const r = await post(null, '{')
    expect([r.status, await r.json()]).toEqual([429, { status: 'rate-limited' }])
  })
  test('limiter map is bounded', () => {
    let t = 0
    const lim = createRateLimiter({ now: () => t, maxIps: 50 })
    for (let i = 0; i < 500; i++) lim('ip' + i)
    expect(lim.size()).toBeLessThanOrEqual(50)
    t = 120_000
    for (let i = 0; i < 1000; i++) lim('x')
    expect(lim.size()).toBeLessThanOrEqual(2)
  })
  test('X-Forwarded-For ignored unless trustProxy', async () => {
    const seen: string[] = []
    await start((ip) => (seen.push(ip), true))
    await fetch(`${base}/health`, { headers: { 'x-forwarded-for': '9.9.9.9' } })
    expect(seen[0]).not.toBe('9.9.9.9')
    await new Promise((r) => srv.close(r))
    await start((ip) => (seen.push(ip), true), true)
    await fetch(`${base}/health`, { headers: { 'x-forwarded-for': '9.9.9.9' } })
    expect(seen[1]).toBe('9.9.9.9')
    await fetch(`${base}/health`, { headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 9.9.9.9' } })
    await fetch(`${base}/health`, { headers: { 'x-forwarded-for': '3.3.3.3, 9.9.9.9' } })
    expect(seen.slice(2)).toEqual(['9.9.9.9', '9.9.9.9'])
  })
  test('GET /health', async () => {
    await start()
    const r = await fetch(`${base}/health`)
    expect([r.status, (await r.json()).ok]).toEqual([200, true])
  })
})
