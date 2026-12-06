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

function deploymentsDir(files: Record<string, unknown>): URL {
  const dir = mkdtempSync(join(tmpdir(), 'nocap-dep-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(body))
  return pathToFileURL(dir + '/')
}

test('loadAddresses reads A\'s Sepolia deployment file', () => {
  assert.deepEqual(loadAddresses(11155111), {
    chainId: 11155111,
    escrow: '0x303C1aF6E73F2c18FCa4eCeB03C4A4876A4B07cC',
    usdc: '0x408Aabc54d67f6909fa6043eD8Ef503a09b8aeeC',
    deployBlock: 12275646,
    identityRegistry: '0x8004A818BFB912233c491871b3d84c89A494BD9e', // official ERC-8004, from 11155111-demo.json
  })
})

test('loadAddresses fails loudly, naming the file and field', () => {
  const escrow = '0x1111111111111111111111111111111111111111'
  assert.throws(() => loadAddresses(31337, deploymentsDir({})), /contracts\/deployments\/31337\.json not found/)
  assert.throws(() => loadAddresses(31337, deploymentsDir({ '31337.json': { chainId: 1, Escrow: escrow, MockUSDC: escrow } })), /"chainId" is 1, expected 31337/)
  assert.throws(() => loadAddresses(31337, deploymentsDir({ '31337.json': { chainId: 31337, Escrow: escrow } })), /31337\.json: "MockUSDC" is not an address/)
  assert.deepEqual(loadAddresses(31337, deploymentsDir({ '31337.json': { chainId: 31337, Escrow: escrow, MockUSDC: escrow } })), { chainId: 31337, escrow, usdc: escrow })
})
