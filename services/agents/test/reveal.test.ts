import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { DisputeReveal } from '@nocap/agent-tools'
import { postReveal } from '../src/seller.js'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const reveal: DisputeReveal = { chainId: 11155111, escrow: '0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC', jobId: 42n, request: '{"days":1}', agentContext: '{}', deliverable: '{"x":1}', ephPriv: `0x${'11'.repeat(32)}`, nonce: `0x${'22'.repeat(24)}` }

test('postReveal: POST <EVALUATOR_URL>/reveal, JSON with chainId and jobId as decimal strings (C server.ts); non-2xx throws', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  let status = 200
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    return new Response('{"error":"busy"}', { status })
  }) as typeof fetch
  const send = postReveal('https://evaluator.example/api/')
  await send(reveal)
  assert.equal(calls[0].url, 'https://evaluator.example/api/reveal')
  assert.equal(calls[0].init?.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init?.body as string), { ...reveal, chainId: '11155111', jobId: '42' })
  status = 503
  await assert.rejects(send(reveal), /job 42: HTTP 503 .*busy/)
})

test('postReveal refuses plain HTTP except to this machine (the reveal decrypts the delivery)', () => {
  assert.throws(() => postReveal('http://evaluator.example'), /must be https/)
  postReveal('http://127.0.0.1:8787')
  postReveal('http://localhost:8787')
})
