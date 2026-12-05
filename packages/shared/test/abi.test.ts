import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { encodeFunctionData } from 'viem'
import { sellerStakeAbi } from '../src/index.js'

describe('sellerStakeAbi', () => {
  it('matches the forge-generated SellerStake.json', () => {
    const json = JSON.parse(readFileSync(new URL('../src/abi/SellerStake.json', import.meta.url), 'utf8'))
    expect(sellerStakeAbi).toEqual(json)
  })

  it('is typed for viem', () => {
    const data = encodeFunctionData({ abi: sellerStakeAbi, functionName: 'executeSlash', args: [1n, 25_000_000n] })
    expect(data.slice(0, 10)).toMatch(/^0x[0-9a-f]{8}$/)
  })
})
