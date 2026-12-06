import { describe, expect, it } from 'vitest'
import type { Address } from 'viem'
import { assertRoleWalletsSeparate } from '../src/account.js'
import { buildPermissionPlan } from '../src/permissions.js'

const wallets = {
  evaluator: '0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa',
  admin: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB',
  executor: '0xcCCCcCCcCCCCCcCcCCCCcCcCCcccCcCCCcccCcCc',
} as const
const plan = buildPermissionPlan({ sellerStake: '0x1111111111111111111111111111111111111111' }, wallets)
const core = {
  owner: '0x0000000000000000000000000000000000000001' as Address,
  broadcasters: ['0x0000000000000000000000000000000000000002' as Address],
  recovery: '0x0000000000000000000000000000000000000003' as Address,
}

describe('assertRoleWalletsSeparate (§7.2: role wallets differ from owner, broadcaster, recovery)', () => {
  it('passes when all six addresses are distinct', () => {
    expect(() => assertRoleWalletsSeparate(plan, core)).not.toThrow()
  })
  it.each([
    ['owner', { ...core, owner: wallets.executor as Address }],
    ['broadcaster', { ...core, broadcasters: [wallets.evaluator.toLowerCase() as Address] }],
    ['recovery', { ...core, recovery: wallets.admin as Address }],
  ])('rejects a role wallet equal to the %s', (who, c) => {
    expect(() => assertRoleWalletsSeparate(plan, c)).toThrow(new RegExp(who))
  })
})
