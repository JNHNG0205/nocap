import { GUARD_CONTROLLER_FUNCTION_SELECTORS } from '@bloxchain/sdk'
import { toFunctionSelector, type Hex } from 'viem'
import type { GovernedTargets, RoleName } from './permissions.js'

export function selectorOf(sig: string): Hex {
  return toFunctionSelector(sig)
}

/**
 * The six governed target functions (tech doc §7.2, TRD 9.2–9.3). Signatures verified against the contracts:
 * - SellerStake `executeSlash`, `setGovernance` (ours).
 * - EvaluatorRegistry `add(address)`, `remove(address)` (role A). It has no setGovernance: its governance moves
 *   once, by the deployer's `handOverGovernance(account)`, so it is not a setGovernance target.
 * - SeedList `update(bytes32)`, Feedback `overrideOutcome(uint256,uint8)`. Feedback cannot expose
 *   `override(uint256,uint8)`: `override` is a reserved Solidity keyword.
 * permissions.test.ts checks each signature against the contract ABIs.
 */
export const TARGET_FUNCTIONS = {
  executeSlash: { signature: 'executeSlash(uint256,uint256)', operationName: 'NOCAP_EXECUTE_SLASH', targets: ['sellerStake'], requester: 'NOCAP_EVALUATOR' },
  overrideOutcome: { signature: 'overrideOutcome(uint256,uint8)', operationName: 'NOCAP_FEEDBACK_OVERRIDE', targets: ['feedback'], requester: 'NOCAP_EVALUATOR' },
  remove: { signature: 'remove(address)', operationName: 'NOCAP_EVALUATOR_REMOVE', targets: ['evaluatorRegistry'], requester: 'NOCAP_EVALUATOR' },
  add: { signature: 'add(address)', operationName: 'NOCAP_EVALUATOR_ADD', targets: ['evaluatorRegistry'], requester: 'NOCAP_ADMIN' },
  update: { signature: 'update(bytes32)', operationName: 'NOCAP_SEED_LIST_UPDATE', targets: ['seedList'], requester: 'NOCAP_ADMIN' },
  setGovernance: { signature: 'setGovernance(address)', operationName: 'NOCAP_SET_GOVERNANCE', targets: ['sellerStake', 'seedList', 'feedback'], requester: 'NOCAP_ADMIN' },
} as const satisfies Record<string, { signature: string; operationName: string; targets: readonly (keyof GovernedTargets)[]; requester: RoleName }>

/** GuardController handler selectors, taken from the SDK (not hand-typed). */
export const HANDLER_SELECTORS = {
  request: GUARD_CONTROLLER_FUNCTION_SELECTORS.EXECUTE_WITH_TIMELOCK_SELECTOR,
  approve: GUARD_CONTROLLER_FUNCTION_SELECTORS.APPROVE_TIMELOCK_EXECUTION_SELECTOR,
  cancel: GUARD_CONTROLLER_FUNCTION_SELECTORS.CANCEL_TIMELOCK_EXECUTION_SELECTOR,
} as const
