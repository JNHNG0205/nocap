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
