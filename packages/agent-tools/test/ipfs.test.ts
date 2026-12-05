// Escrow flows are tested against Anvil in services/agents/test/tools.test.ts.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fsIpfs, memoryIpfs } from '../src/ipfs.js'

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

test('pinata store: v3 upload with bearer JWT and network=public, read back through the gateway', async () => {
  const { createServer } = await import('node:http')
  const { pinataIpfs } = await import('../src/ipfs.js')
  const stored = new Map<string, Buffer>()
  let seen: { auth?: string; body?: string } = {}
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    if (req.method === 'POST' && req.url === '/v3/files') {
      seen = { auth: req.headers.authorization, body: body.toString('latin1') }
      stored.set('bafkreitest', Buffer.from([7, 8, 9]))
      return res.end(JSON.stringify({ data: { id: 'x', cid: 'bafkreitest' } }))
    }
    const m = req.url?.match(/^\/ipfs\/(\w+)$/)
    if (m && stored.has(m[1])) return res.end(stored.get(m[1]))
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    const ipfs = pinataIpfs({ jwt: 'test-jwt', gateway: base + '/', uploadUrl: `${base}/v3/files` })
    assert.equal(await ipfs.add(new Uint8Array([7, 8, 9])), 'bafkreitest')
    assert.equal(seen.auth, 'Bearer test-jwt')
    assert.match(seen.body!, /name="network"\r\n\r\npublic/)
    assert.match(seen.body!, /name="file"; filename="nocap-delivery.bin"/)
    assert.deepEqual(await ipfs.get('bafkreitest'), new Uint8Array([7, 8, 9]))
    await assert.rejects(ipfs.get('bafkreimissing'), /404/)
    await assert.rejects(ipfs.get('../etc'), /not a CID/)
  } finally {
    server.close()
  }
})
