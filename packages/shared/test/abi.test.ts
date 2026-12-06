import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { encodeFunctionData, toFunctionSelector } from 'viem'
import { JobState, escrowAbi, evaluatorRegistryAbi, feedbackAbi, seedListAbi, sellerStakeAbi } from '../src/index.js'

const root = new URL('../../../contracts/', import.meta.url)
/** forge build artifact ABI, or null when contracts/out has not been built. */
const forgeAbi = (contract: string): { type: string; name?: string }[] | null => {
  const f = new URL(`out/${contract}.sol/${contract}.json`, root)
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).abi : null
}
/** Every hand-kept entry must equal the forge entry of the same type and name. */
const expectSubsetOf = (abi: readonly { type: string; name?: string }[], contract: string) => {
  const out = forgeAbi(contract)
  if (!out) return
  for (const e of abi) expect(out.find((o) => o.type === e.type && o.name === e.name), `${contract}.${e.name}`).toEqual(e)
}

describe('sellerStakeAbi', () => {
  it('matches the forge-generated SellerStake.json', () => {
    const json = JSON.parse(readFileSync(new URL('../src/abi/SellerStake.json', import.meta.url), 'utf8'))
    expect(sellerStakeAbi).toEqual(json)
  })

  it('matches contracts/out when built', () => {
    const out = forgeAbi('SellerStake')
    if (out) expect(sellerStakeAbi).toEqual(out)
  })

  it('is typed for viem', () => {
    const data = encodeFunctionData({ abi: sellerStakeAbi, functionName: 'executeSlash', args: [1n, 25_000_000n] })
    expect(data.slice(0, 10)).toMatch(/^0x[0-9a-f]{8}$/)
  })
})

describe.each([
  ['SeedList', seedListAbi],
  ['Feedback', feedbackAbi],
] as const)('%s abi (TRD 6.4, 3.6)', (name, abi) => {
  it(`matches the forge-generated ${name}.json`, () => {
    const json = JSON.parse(readFileSync(new URL(`../src/abi/${name}.json`, import.meta.url), 'utf8'))
    expect(abi).toEqual(json)
  })

  it('matches contracts/out when built', () => {
    const out = forgeAbi(name)
    if (out) expect(abi).toEqual(out)
  })
})

describe('seedListAbi / feedbackAbi are typed for viem', () => {
  it('encodes update(bytes32) and overrideOutcome(uint256,uint8)', () => {
    const u = encodeFunctionData({ abi: seedListAbi, functionName: 'update', args: [`0x${'11'.repeat(32)}`] })
    expect(u.slice(0, 10)).toBe(toFunctionSelector('update(bytes32)'))
    const o = encodeFunctionData({ abi: feedbackAbi, functionName: 'overrideOutcome', args: [7n, 2] })
    expect(o.slice(0, 10)).toBe(toFunctionSelector('overrideOutcome(uint256,uint8)'))
  })
})

describe('escrowAbi (role A Escrow.sol)', () => {
  it('has the members the evaluator uses', () => {
    expect(escrowAbi.map((e) => e.name).sort()).toEqual(
      ['EvaluationRequested', 'JobFunded', 'JobSubmitted', 'complete', 'jobs', 'registry', 'reject'],
    )
  })

  it('each entry matches contracts/out/Escrow.sol when built', () => expectSubsetOf(escrowAbi, 'Escrow'))
  it('evaluatorRegistryAbi matches contracts/out/EvaluatorRegistry.sol when built', () =>
    expectSubsetOf(evaluatorRegistryAbi, 'EvaluatorRegistry'))

  it('JobState follows `enum State` in Escrow.sol', () => {
    const src = readFileSync(new URL('src/Escrow.sol', root), 'utf8')
    const names = /enum State \{([^}]*)\}/.exec(src)![1].split(',').map((s) => s.trim())
    expect(Object.entries(JobState)).toEqual(names.map((n, i) => [n, i]))
  })
})
