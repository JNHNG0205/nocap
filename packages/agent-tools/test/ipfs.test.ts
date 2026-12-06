// Escrow flows are tested against Anvil in services/agents/test/tools.test.ts.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { fsIpfs, memoryIpfs, pinataIpfs } from '../src/ipfs.js'

for (const [name, make] of [['memory', () => memoryIpfs()], ['fs', () => fsIpfs(mkdtempSync(join(tmpdir(), 'nocap-ipfs-')))]] as const) {
  test(`${name} store: add/get round trip, content-addressed, unknown id fails`, async () => {
    const ipfs = make()
    const id = await ipfs.add(new Uint8Array([1, 2, 3]))
    assert.match(id, /^local-sha256-[0-9a-f]{64}$/)
    assert.equal(await ipfs.add(new Uint8Array([1, 2, 3])), id)
    assert.deepEqual(await ipfs.get(id), new Uint8Array([1, 2, 3]))
    await assert.rejects(ipfs.get('local-sha256-' + '0'.repeat(64)))
  })
}


// Pinata over a mock fetch: no network, no JWT.
type Call = { url: string; init?: RequestInit }
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})
function mockFetch(respond: (c: Call) => Response): Call[] {
  const calls: Call[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const c = { url: String(input), init }
    calls.push(c)
    return respond(c)
  }) as typeof fetch
  return calls
}

test('pinata store: v3 upload with bearer JWT and network=public, read back through the gateway', async () => {
  const calls = mockFetch(({ url }) =>
    url === 'https://uploads.pinata.cloud/v3/files'
      ? Response.json({ data: { id: 'x', cid: 'bafkreitest' } })
      : url === 'https://demo.mypinata.cloud/ipfs/bafkreitest'
        ? new Response(new Uint8Array([7, 8, 9]))
        : new Response(null, { status: 404 }),
  )
  const ipfs = pinataIpfs({ jwt: 'test-jwt', gateway: 'https://demo.mypinata.cloud/' })
  assert.equal(await ipfs.add(new Uint8Array([7, 8, 9])), 'bafkreitest')
  const up = calls[0]
  assert.equal(up.init?.method, 'POST')
  assert.equal((up.init?.headers as Record<string, string>).Authorization, 'Bearer test-jwt')
  const form = up.init?.body as FormData
  assert.equal(form.get('network'), 'public')
  const file = form.get('file') as File
  assert.equal(file.name, 'nocap-delivery.bin')
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([7, 8, 9]))

  assert.deepEqual(await ipfs.get('bafkreitest'), new Uint8Array([7, 8, 9]))
  assert.equal(calls[1].url, 'https://demo.mypinata.cloud/ipfs/bafkreitest') // trailing slash stripped
  await assert.rejects(ipfs.get('bafkreimissing'), /HTTP 404/)
  await assert.rejects(ipfs.get('../etc'), /not a CID/)
  assert.equal(calls.length, 3) // the bad CID never reached fetch
})

test('pinata store: upload errors are loud', async () => {
  const ipfs = pinataIpfs({ jwt: 'bad', gateway: 'https://demo.mypinata.cloud' })
  mockFetch(() => new Response('{"error":"unauthorized"}', { status: 401 }))
  await assert.rejects(ipfs.add(new Uint8Array([1])), /HTTP 401 .*unauthorized/)
  mockFetch(() => Response.json({ data: {} }))
  await assert.rejects(ipfs.add(new Uint8Array([1])), /no data\.cid/)
})
