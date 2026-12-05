import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { toEventSelector, toFunctionSelector } from 'viem'
import { escrowAbi } from '../src/escrow/abi.js'
import { loadAddresses } from '../src/escrow/addresses.js'
import { escrowAbiSource } from '../scripts/escrow-abi-source.js'

// Event shapes from A's handoff (contracts/deployments/README.md): TRD 3.4 plus buyerEncKey on JobFunded.
const EVENTS: Record<string, string> = {
  JobFunded: 'JobFunded(uint256,address,address,address,uint256,uint64,bytes32,bytes)',
  JobSubmitted: 'JobSubmitted(uint256,string,bytes32,uint64)',
  EvaluationRequested: 'EvaluationRequested(uint256,uint64,uint64)',
  JobCompleted: 'JobCompleted(uint256,address,bytes32)',
  JobRejected: 'JobRejected(uint256,address,bytes32)',
  JobRefunded: 'JobRefunded(uint256,uint8)',
}

test('escrow events are the six A documented', () => {
  const evs = escrowAbi.filter((i) => i.type === 'event')
  assert.deepEqual(evs.map((e) => e.name).sort(), Object.keys(EVENTS).sort())
  for (const e of evs) assert.equal(toEventSelector(e), toEventSelector(EVENTS[e.name]), e.name)
  assert.equal(toFunctionSelector(escrowAbi.find((i) => i.type === 'function' && i.name === 'fund')!), toFunctionSelector('fund(address,uint256,uint64,bytes32,bytes)'))
})

const built = existsSync(new URL('../../../contracts/out/Escrow.sol/Escrow.json', import.meta.url))
test('src/escrow/abi.ts is up to date with contracts/out (pnpm --filter @nocap/shared gen:abi)', { skip: !built && 'contracts/out not built' }, () => {
  const committed = readFileSync(new URL('../src/escrow/abi.ts', import.meta.url), 'utf8').replaceAll('\r', '')
  assert.equal(committed, escrowAbiSource())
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
