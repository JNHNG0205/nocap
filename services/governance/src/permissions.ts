import { TxAction } from '@bloxchain/sdk'
import { isAddress, zeroAddress, type Hex } from 'viem'
import { HANDLER_SELECTORS, TARGET_FUNCTIONS, selectorOf } from './selectors.js'

export { TxAction }

// §7.1 types
// Optional in the pure plan only; the CLI's configure requires all four (missingTargets), since it runs once.
export type GovernedTargets = { sellerStake: Hex; evaluatorRegistry?: Hex; seedList?: Hex; feedback?: Hex }
export const REQUIRED_TARGETS = ['sellerStake', 'evaluatorRegistry', 'seedList', 'feedback'] as const satisfies readonly (keyof GovernedTargets)[]

/** Targets the one-time configure still lacks. Handler grants can't be re-applied, so configure needs all four. */
export function missingTargets(t: Partial<GovernedTargets>): (keyof GovernedTargets)[] {
  return REQUIRED_TARGETS.filter((k) => !t[k])
}
export type RoleWallets = { evaluator: Hex; admin: Hex; executor: Hex }
export type RoleName = 'NOCAP_EVALUATOR' | 'NOCAP_ADMIN' | 'NOCAP_EXECUTOR'
export type FunctionReg = { signature: string; selector: Hex; operationName: string; actions: TxAction[] }
export type Grant = { role: RoleName; selector: Hex; actions: TxAction[] } // handlerForSelectors resolved by SDK helper at apply time
export type PermissionPlan = {
  functions: FunctionReg[]
  whitelist: { selector: Hex; target: Hex }[]
  roles: { name: RoleName; wallet: Hex; maxWallets: 1 }[]
  grants: Grant[]
}

const { EXECUTE_TIME_DELAY_REQUEST: REQUEST, EXECUTE_TIME_DELAY_APPROVE: APPROVE, EXECUTE_TIME_DELAY_CANCEL: CANCEL } = TxAction

function checkWallets(w: RoleWallets): void {
  const all = [w.evaluator, w.admin, w.executor]
  for (const a of all) {
    if (!isAddress(a, { strict: false })) throw new Error(`role wallet is not an address: ${a}`)
    if (a.toLowerCase() === zeroAddress) throw new Error('role wallet is the zero address')
  }
  if (new Set(all.map((a) => a.toLowerCase())).size !== all.length) {
    throw new Error('role wallets must be distinct: no key may hold two of EVALUATOR/ADMIN/EXECUTOR')
  }
}

/** Governed functions the plan does not whitelist on every target they need. Empty means the full §7.2 plan. */
export function incompleteFunctions(plan: PermissionPlan): (keyof typeof TARGET_FUNCTIONS)[] {
  return (Object.keys(TARGET_FUNCTIONS) as (keyof typeof TARGET_FUNCTIONS)[]).filter((k) => {
    const selector = selectorOf(TARGET_FUNCTIONS[k].signature)
    return plan.whitelist.filter((w) => w.selector === selector).length !== TARGET_FUNCTIONS[k].targets.length
  })
}

/**
 * Pure: the §7.2 permission matrix for the deployed targets. Only time-delay actions (0–2)
 * appear anywhere; meta actions (3–8) would skip the time-lock.
 *
 * Bloxchain checks a role's action on both the handler selector and the target selector, and
 * accepts one FunctionPermission per (role, selector). So each role gets one grant per target
 * selector, plus one per handler it uses, with the actions merged.
 */
export function buildPermissionPlan(t: GovernedTargets, w: RoleWallets): PermissionPlan {
  checkWallets(w)

  const functions: FunctionReg[] = []
  const whitelist: PermissionPlan['whitelist'] = []
  const requested: Record<'NOCAP_EVALUATOR' | 'NOCAP_ADMIN', Hex[]> = { NOCAP_EVALUATOR: [], NOCAP_ADMIN: [] }

  for (const fn of Object.values(TARGET_FUNCTIONS)) {
    const targets = fn.targets.map((k) => t[k]).filter((a): a is Hex => a !== undefined)
    if (targets.length === 0) continue
    const selector = selectorOf(fn.signature)
    functions.push({ signature: fn.signature, selector, operationName: fn.operationName, actions: [REQUEST, APPROVE, CANCEL] })
    for (const target of targets) whitelist.push({ selector, target })
    requested[fn.requester].push(selector)
  }

  const grants: Grant[] = []
  for (const role of ['NOCAP_EVALUATOR', 'NOCAP_ADMIN'] as const) {
    for (const selector of requested[role]) grants.push({ role, selector, actions: [REQUEST] })
    grants.push({ role, selector: HANDLER_SELECTORS.request, actions: [REQUEST] })
  }
  for (const f of functions) grants.push({ role: 'NOCAP_EXECUTOR', selector: f.selector, actions: [APPROVE, CANCEL] })
  grants.push({ role: 'NOCAP_EXECUTOR', selector: HANDLER_SELECTORS.approve, actions: [APPROVE] })
  grants.push({ role: 'NOCAP_EXECUTOR', selector: HANDLER_SELECTORS.cancel, actions: [CANCEL] })

  return {
    functions,
    whitelist,
    roles: [
      { name: 'NOCAP_EVALUATOR', wallet: w.evaluator, maxWallets: 1 },
      { name: 'NOCAP_ADMIN', wallet: w.admin, maxWallets: 1 },
      { name: 'NOCAP_EXECUTOR', wallet: w.executor, maxWallets: 1 },
    ],
    grants,
  }
}
