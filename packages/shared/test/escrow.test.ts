import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { toEventSelector, toFunctionSelector } from 'viem'
import { escrowAbi } from '../src/escrow/abi.js'
import { loadAddresses } from '../src/escrow/addresses.js'

// Names and argument order copied from TRD 3.3 / 3.4; types are the ones in docs/handoff-D.md.
const TRD_FUNCTIONS: Record<string, [string, string[]]> = {
  fund: ['fund(address,uint256,uint64,bytes32,bytes)', ['seller', 'amount', 'expiry', 'specHash', 'buyerEncKey']],
  submit: ['submit(uint256,string,bytes32)', ['jobId', 'deliveryCid', 'ciphertextHash']],
  confirm: ['confirm(uint256)', ['jobId']],
  requestEvaluation: ['requestEvaluation(uint256)', ['jobId']],
  complete: ['complete(uint256,bytes32)', ['jobId', 'reasonHash']],
  reject: ['reject(uint256,bytes32)', ['jobId', 'reasonHash']],
  claimRefund: ['claimRefund(uint256)', ['jobId']],
}
const TRD_EVENTS: Record<string, [string, string[]]> = {
  JobFunded: ['JobFunded(uint256,address,address,address,uint256,uint64,bytes32)', ['jobId', 'buyer', 'seller', 'evaluator', 'amount', 'expiry', 'specHash']],
  JobSubmitted: ['JobSubmitted(uint256,string,bytes32,uint64)', ['jobId', 'deliveryCid', 'ciphertextHash', 'confirmDeadline']],
  EvaluationRequested: ['EvaluationRequested(uint256,uint64,uint64)', ['jobId', 'evalDeadline', 'finalDeadline']],
  JobCompleted: ['JobCompleted(uint256,address,bytes32)', ['jobId', 'by', 'reasonHash']],
  JobRejected: ['JobRejected(uint256,address,bytes32)', ['jobId', 'evaluator', 'reasonHash']],
  JobRefunded: ['JobRefunded(uint256,uint8)', ['jobId', 'reason']],
}

test('escrow ABI functions match TRD 3.3 exactly, and nothing else', () => {
  const fns = escrowAbi.filter((i) => i.type === 'function')
  assert.deepEqual(fns.map((f) => f.name).sort(), Object.keys(TRD_FUNCTIONS).sort())
  for (const f of fns) {
    const [sig, names] = TRD_FUNCTIONS[f.name]
    assert.equal(toFunctionSelector(f), toFunctionSelector(sig), f.name)
    assert.deepEqual(f.inputs.map((i) => i.name), names, f.name)
  }
})

test('escrow ABI events match TRD 3.4 exactly, and nothing else', () => {
  const evs = escrowAbi.filter((i) => i.type === 'event')
  assert.deepEqual(evs.map((e) => e.name).sort(), Object.keys(TRD_EVENTS).sort())
  for (const e of evs) {
    const [sig, names] = TRD_EVENTS[e.name]
    assert.equal(toEventSelector(e), toEventSelector(sig), e.name)
    assert.deepEqual(e.inputs.map((i) => i.name), names, e.name)
  }
})

function configDir(files: Record<string, unknown>): URL {
  const dir = mkdtempSync(join(tmpdir(), 'nocap-addr-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(body))
  return pathToFileURL(dir + '/')
}

test('loadAddresses returns the three fields', () => {
  const escrow = '0x1111111111111111111111111111111111111111'
  const usdc = '0x2222222222222222222222222222222222222222'
  const dir = configDir({ 'addresses.anvil.json': { chainId: 31337, escrow, usdc, extra: 'kept by A' } })
  assert.deepEqual(loadAddresses('anvil', dir), { chainId: 31337, escrow, usdc })
  const withBlock = configDir({ 'addresses.sepolia.json': { chainId: 11155111, escrow, usdc, deployBlock: 7 } })
  assert.deepEqual(loadAddresses('sepolia', withBlock), { chainId: 11155111, escrow, usdc, deployBlock: 7 })
})

test('loadAddresses names the file and the null field', () => {
  const dir = configDir({ 'addresses.sepolia.json': { chainId: 11155111, escrow: null, usdc: null } })
  assert.throws(() => loadAddresses('sepolia', dir), /config\/addresses\.sepolia\.json: "escrow" is null/)
  const dir2 = configDir({ 'addresses.tachi-signet.json': { chainId: null, escrow: null, usdc: null } })
  assert.throws(() => loadAddresses('tachi-signet', dir2), /config\/addresses\.tachi-signet\.json: "chainId" is null/)
  const dir3 = configDir({ 'addresses.anvil.json': { chainId: 31337, escrow: '0x1111111111111111111111111111111111111111', usdc: 'nope' } })
  assert.throws(() => loadAddresses('anvil', dir3), /"usdc" is not an address/)
})

test('the committed Sepolia and Tachi placeholders are rejected until A deploys', () => {
  assert.throws(() => loadAddresses('sepolia'), /addresses\.sepolia\.json: "escrow" is null/)
  assert.throws(() => loadAddresses('tachi-signet'), /addresses\.tachi-signet\.json: "chainId" is null/)
})
