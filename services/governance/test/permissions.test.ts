import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { toFunctionSelector, type AbiFunction, type Hex } from 'viem'
import { feedbackAbi, seedListAbi, sellerStakeAbi } from '@nocap/shared'
import { REQUIRED_TARGETS, TxAction, buildPermissionPlan, incompleteFunctions, missingTargets, type GovernedTargets, type RoleName, type RoleWallets } from '../src/permissions.js'
import { HANDLER_SELECTORS, TARGET_FUNCTIONS, selectorOf } from '../src/selectors.js'
import { applyPermissionPlan, makeClients } from '../src/account.js'

const allTargets: GovernedTargets = {
  sellerStake: '0x1111111111111111111111111111111111111111',
  evaluatorRegistry: '0x2222222222222222222222222222222222222222',
  seedList: '0x3333333333333333333333333333333333333333',
  feedback: '0x4444444444444444444444444444444444444444',
}
const wallets: RoleWallets = {
  evaluator: '0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa',
  admin: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB',
  executor: '0xcCCCcCCcCCCCCcCcCCCCcCcCCcccCcCCCcccCcCc',
}

const sel = (name: keyof typeof TARGET_FUNCTIONS) => selectorOf(TARGET_FUNCTIONS[name].signature)
const SIX = (['executeSlash', 'overrideOutcome', 'remove', 'add', 'update', 'setGovernance'] as const).map(sel)
const { request: H_REQ, approve: H_APP, cancel: H_CAN } = HANDLER_SELECTORS

function grantsOf(plan: ReturnType<typeof buildPermissionPlan>, role: RoleName) {
  return plan.grants.filter((g) => g.role === role)
}
function selectorsWith(plan: ReturnType<typeof buildPermissionPlan>, role: RoleName, action: TxAction, among: Hex[]) {
  return new Set(grantsOf(plan, role).filter((g) => among.includes(g.selector) && g.actions.includes(action)).map((g) => g.selector))
}

describe('selectors', () => {
  it('handler selectors from the SDK match the GuardController signatures', () => {
    expect(H_REQ).toBe(toFunctionSelector('executeWithTimeLock(address,uint256,bytes4,bytes,uint256,bytes32)'))
    expect(H_APP).toBe(toFunctionSelector('approveTimeLockExecution(uint256)'))
    expect(H_CAN).toBe(toFunctionSelector('cancelTimeLockExecution(uint256)'))
  })
  it('selectorOf is viem toFunctionSelector', () => {
    expect(selectorOf('executeSlash(uint256,uint256)')).toBe(toFunctionSelector('executeSlash(uint256,uint256)'))
  })
})

// Real signatures: every governed function exists on every contract it targets (TRD 9.2–9.3).
const registryOut = new URL('../../../contracts/out/EvaluatorRegistry.sol/EvaluatorRegistry.json', import.meta.url)
const registryAbi = existsSync(registryOut) ? JSON.parse(readFileSync(registryOut, 'utf8')).abi : null
const abiOf: Record<keyof GovernedTargets, readonly unknown[] | null> = {
  sellerStake: sellerStakeAbi,
  seedList: seedListAbi,
  feedback: feedbackAbi,
  evaluatorRegistry: registryAbi,
}
const signaturesOf = (abi: readonly unknown[]) =>
  (abi as AbiFunction[]).filter((e) => e.type === 'function').map((e) => `${e.name}(${e.inputs.map((i) => i.type).join(',')})`)

describe('target signatures match the contracts', () => {
  for (const [name, fn] of Object.entries(TARGET_FUNCTIONS)) {
    for (const target of fn.targets) {
      it(`${name}: ${fn.signature} exists on ${target}`, () => {
        const abi = abiOf[target]
        if (!abi) return // contracts/out not built
        expect(signaturesOf(abi)).toContain(fn.signature)
      })
    }
  }
  it('Feedback uses overrideOutcome: `override` is a reserved Solidity keyword', () => {
    expect(TARGET_FUNCTIONS.overrideOutcome.signature).toBe('overrideOutcome(uint256,uint8)')
  })
  it('EvaluatorRegistry has no setGovernance, so it is not a setGovernance target', () => {
    expect(TARGET_FUNCTIONS.setGovernance.targets).not.toContain('evaluatorRegistry')
    if (registryAbi) expect(signaturesOf(registryAbi)).not.toContain('setGovernance(address)')
  })
})

describe('missingTargets (configure runs once, so all four are required)', () => {
  it('none missing for the full set', () => {
    expect(REQUIRED_TARGETS).toEqual(['sellerStake', 'evaluatorRegistry', 'seedList', 'feedback'])
    expect(missingTargets(allTargets)).toEqual([])
  })
  it('names each missing target', () => {
    expect(missingTargets({ sellerStake: allTargets.sellerStake })).toEqual(['evaluatorRegistry', 'seedList', 'feedback'])
    expect(missingTargets({ ...allTargets, feedback: undefined })).toEqual(['feedback'])
  })
})

describe('buildPermissionPlan', () => {
  const plan = buildPermissionPlan(allTargets, wallets)

  it('no meta actions', () => {
    expect(plan.grants.flatMap((g) => g.actions).every((a) => a <= 2)).toBe(true)
    expect(plan.functions.flatMap((f) => f.actions).every((a) => a <= 2)).toBe(true)
  })

  it('no role both requests and approves', () => {
    for (const role of ['NOCAP_EVALUATOR', 'NOCAP_ADMIN', 'NOCAP_EXECUTOR'] as const) {
      const actions = new Set(grantsOf(plan, role).flatMap((g) => g.actions))
      expect(actions.has(TxAction.EXECUTE_TIME_DELAY_REQUEST) && actions.has(TxAction.EXECUTE_TIME_DELAY_APPROVE)).toBe(false)
    }
  })

  it('evaluator requests exactly executeSlash, overrideOutcome, remove; admin exactly add, update, setGovernance', () => {
    const R = TxAction.EXECUTE_TIME_DELAY_REQUEST
    expect(selectorsWith(plan, 'NOCAP_EVALUATOR', R, SIX)).toEqual(new Set([sel('executeSlash'), sel('overrideOutcome'), sel('remove')]))
    expect(selectorsWith(plan, 'NOCAP_ADMIN', R, SIX)).toEqual(new Set([sel('add'), sel('update'), sel('setGovernance')]))
    for (const role of ['NOCAP_EVALUATOR', 'NOCAP_ADMIN'] as const) {
      for (const g of grantsOf(plan, role)) expect(g.actions).toEqual([R])
    }
  })

  it('requesters hold REQUEST on executeWithTimeLock', () => {
    for (const role of ['NOCAP_EVALUATOR', 'NOCAP_ADMIN'] as const) {
      expect(grantsOf(plan, role).find((g) => g.selector === H_REQ)?.actions).toEqual([TxAction.EXECUTE_TIME_DELAY_REQUEST])
    }
  })

  it('executor approves and cancels all six, on target selectors and the matching handlers', () => {
    const A = TxAction.EXECUTE_TIME_DELAY_APPROVE
    const C = TxAction.EXECUTE_TIME_DELAY_CANCEL
    expect(selectorsWith(plan, 'NOCAP_EXECUTOR', A, SIX)).toEqual(new Set(SIX))
    expect(selectorsWith(plan, 'NOCAP_EXECUTOR', C, SIX)).toEqual(new Set(SIX))
    const ex = grantsOf(plan, 'NOCAP_EXECUTOR')
    expect(ex.find((g) => g.selector === H_APP)?.actions).toEqual([A])
    expect(ex.find((g) => g.selector === H_CAN)?.actions).toEqual([C])
    expect(ex.some((g) => g.selector === H_REQ)).toBe(false)
    for (const g of ex) expect(g.actions.every((a) => a === A || a === C)).toBe(true)
  })

  it('every grant pairs a target selector with its handler selector', () => {
    const handlerFor = { [TxAction.EXECUTE_TIME_DELAY_REQUEST]: H_REQ, [TxAction.EXECUTE_TIME_DELAY_APPROVE]: H_APP, [TxAction.EXECUTE_TIME_DELAY_CANCEL]: H_CAN } as Record<number, Hex>
    const handlers = Object.values(handlerFor)
    for (const g of plan.grants.filter((g) => !handlers.includes(g.selector))) {
      for (const a of g.actions) {
        expect(plan.grants.find((h) => h.role === g.role && h.selector === handlerFor[a])?.actions).toContain(a)
      }
    }
  })

  it('one grant per (role, selector), since Bloxchain rejects a second addFunctionToRole', () => {
    const keys = plan.grants.map((g) => `${g.role}:${g.selector}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('whitelist is exactly the §7.2 set; setGovernance on SellerStake, SeedList, Feedback only, registered once', () => {
    const pairs = plan.whitelist.map((w) => `${w.selector}@${w.target}`).sort()
    const expected = [
      [sel('executeSlash'), allTargets.sellerStake],
      [sel('overrideOutcome'), allTargets.feedback!],
      [sel('remove'), allTargets.evaluatorRegistry!],
      [sel('add'), allTargets.evaluatorRegistry!],
      [sel('update'), allTargets.seedList!],
      // EvaluatorRegistry has a one-shot handOverGovernance and no setGovernance (role A's contract).
      ...[allTargets.sellerStake, allTargets.seedList!, allTargets.feedback!].map((t) => [sel('setGovernance'), t]),
    ].map(([s, t]) => `${s}@${t}`).sort()
    expect(pairs).toEqual(expected)
    expect(plan.functions.filter((f) => f.selector === sel('setGovernance'))).toHaveLength(1)
    expect(plan.functions.map((f) => f.selector).sort()).toEqual([...SIX].sort())
    for (const w of plan.whitelist) expect(plan.functions.some((f) => f.selector === w.selector)).toBe(true)
    for (const f of plan.functions) expect(f.actions).toEqual([0, 1, 2])
  })

  it('roles: three, one wallet each', () => {
    expect(plan.roles).toEqual([
      { name: 'NOCAP_EVALUATOR', wallet: wallets.evaluator, maxWallets: 1 },
      { name: 'NOCAP_ADMIN', wallet: wallets.admin, maxWallets: 1 },
      { name: 'NOCAP_EXECUTOR', wallet: wallets.executor, maxWallets: 1 },
    ])
  })

  it('optional targets omitted: only SellerStake', () => {
    const p = buildPermissionPlan({ sellerStake: allTargets.sellerStake }, wallets)
    expect(p.whitelist.map((w) => `${w.selector}@${w.target}`).sort()).toEqual(
      [`${sel('executeSlash')}@${allTargets.sellerStake}`, `${sel('setGovernance')}@${allTargets.sellerStake}`].sort(),
    )
    expect(p.functions.map((f) => f.selector).sort()).toEqual([sel('executeSlash'), sel('setGovernance')].sort())
    const missing = [sel('overrideOutcome'), sel('remove'), sel('add'), sel('update')]
    expect(p.grants.some((g) => missing.includes(g.selector))).toBe(false)
    // EVALUATOR still requests executeSlash, ADMIN still requests setGovernance
    expect(selectorsWith(p, 'NOCAP_EVALUATOR', 0, [sel('executeSlash')]).size).toBe(1)
    expect(selectorsWith(p, 'NOCAP_ADMIN', 0, [sel('setGovernance')]).size).toBe(1)
  })

  it('is deterministic', () => {
    expect(buildPermissionPlan(allTargets, wallets)).toEqual(plan)
  })
})

describe('buildPermissionPlan rejects bad role wallets', () => {
  it('duplicate wallets', () => {
    expect(() => buildPermissionPlan(allTargets, { ...wallets, executor: wallets.evaluator })).toThrow(/distinct/)
    expect(() => buildPermissionPlan(allTargets, { ...wallets, admin: wallets.executor })).toThrow(/distinct/)
  })
  it('the same wallet in different letter case (shared)', () => {
    expect(() => buildPermissionPlan(allTargets, { ...wallets, admin: wallets.evaluator.toLowerCase() as Hex })).toThrow(/distinct/)
  })
  it('zero address', () => {
    expect(() => buildPermissionPlan(allTargets, { ...wallets, admin: '0x0000000000000000000000000000000000000000' })).toThrow(/zero/)
  })
  it('not an address', () => {
    expect(() => buildPermissionPlan(allTargets, { ...wallets, admin: '0x1234' })).toThrow(/address/)
  })
})

describe('applyPermissionPlan refuses a partial plan (configure is one-shot, TRD 9.2–9.3)', () => {
  it('incompleteFunctions: empty for the full plan, names the gaps otherwise', () => {
    expect(incompleteFunctions(buildPermissionPlan(allTargets, wallets))).toEqual([])
    expect(incompleteFunctions(buildPermissionPlan({ ...allTargets, feedback: undefined }, wallets))).toEqual(['overrideOutcome', 'setGovernance'])
    expect(incompleteFunctions(buildPermissionPlan({ sellerStake: allTargets.sellerStake }, wallets))).toEqual(
      ['overrideOutcome', 'remove', 'add', 'update', 'setGovernance'],
    )
  })

  it('throws before any RPC call unless allowPartial', async () => {
    const dead = makeClients('http://127.0.0.1:1') // nothing listens: any RPC call would fail differently
    const partial = buildPermissionPlan({ sellerStake: allTargets.sellerStake }, wallets)
    const signers = { ownerKey: `0x${'11'.repeat(32)}` as Hex, broadcasterKey: `0x${'22'.repeat(32)}` as Hex }
    await expect(applyPermissionPlan(dead, allTargets.sellerStake, partial, signers)).rejects.toThrow(
      /partial plan.*overrideOutcome, remove, add, update, setGovernance/,
    )
    await expect(applyPermissionPlan(dead, allTargets.sellerStake, partial, signers, { allowPartial: true })).rejects.not.toThrow(/partial plan/)
  })
})
