import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { toEventSelector, toFunctionSelector, type AbiEvent, type AbiFunction } from 'viem'
import { escrowAbi } from '@nocap/shared/escrow'

// The stub must expose exactly the shared ABI (plus getJob, the open question to A).
test('stub escrow ABI matches @nocap/shared/escrow', () => {
  const stub = JSON.parse(readFileSync(new URL('../stub-escrow/out/StubEscrow.sol/StubEscrow.json', import.meta.url), 'utf8')).abi
  for (const item of escrowAbi) {
    const sel = item.type === 'function' ? toFunctionSelector(item) : toEventSelector(item)
    const match = stub.find((s: AbiFunction | AbiEvent) =>
      s.type === item.type && (s.type === 'function' ? toFunctionSelector(s) : toEventSelector(s as AbiEvent)) === sel)
    assert.ok(match, `${item.type} ${item.name} missing from stub`)
    if (item.type === 'event') {
      assert.deepEqual(match.inputs.map((i: { indexed: boolean }) => i.indexed), item.inputs.map((i) => i.indexed), item.name)
    }
  }
})

test('stub getJob matches the proposed escrowGetJobAbi', async () => {
  const { escrowGetJobAbi } = await import('@nocap/shared/escrow')
  const stub = JSON.parse(readFileSync(new URL('../stub-escrow/out/StubEscrow.sol/StubEscrow.json', import.meta.url), 'utf8')).abi
  const g = stub.find((s: AbiFunction) => s.name === 'getJob')
  assert.deepEqual(
    g.outputs[0].components.map((c: { name: string; type: string }) => `${c.type} ${c.name}`),
    escrowGetJobAbi[0].outputs[0].components.map((c) => `${c.type} ${c.name}`),
  )
})
