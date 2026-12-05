// Time-locked calls through the governed account (tech doc §7.3.4): request → wait 1 day → approve, or cancel.
import { ALL_ERROR_ABI, GuardController, txIdFromReceipt, waitForTransactionAndAssertInner } from '@bloxchain/sdk'
import { keccak256, size, slice, toBytes, type Address, type Hex } from 'viem'
import { feedbackAbi, seedListAbi, sellerStakeAbi } from '@nocap/shared'
import { wrappers, type Clients } from './account.js'
import { TARGET_FUNCTIONS, selectorOf } from './selectors.js'

const ERRORS = [...(ALL_ERROR_ABI as unknown as readonly unknown[]), ...[...sellerStakeAbi, ...seedListAbi, ...feedbackAbi].filter((x) => x.type === 'error')]

/** Gas the account forwards to the target call. Approve sends this plus overhead, so an estimate can't starve it. */
export const EXEC_GAS_LIMIT = 1_000_000n
const APPROVE_GAS = 3_000_000n

/** operationType = keccak256(operationName) of the registered function the calldata targets. */
export function operationTypeFor(selector: Hex): Hex {
  const fn = Object.values(TARGET_FUNCTIONS).find((f) => selectorOf(f.signature) === selector)
  if (!fn) throw new Error(`selector ${selector} is not a governed NoCap function`)
  return keccak256(toBytes(fn.operationName))
}

/** `executeWithTimeLock(target, 0, selector, params, gasLimit, operationType)` → txId. */
export async function requestCall(c: Clients, account: Address, requesterKey: Hex, target: Address, data: Hex): Promise<bigint> {
  if (size(data) < 4) throw new Error('calldata must start with a 4-byte selector')
  const selector = slice(data, 0, 4)
  const params = size(data) > 4 ? slice(data, 4) : '0x'
  const { guard, from } = wrappers(c, account, requesterKey)
  const res = await guard.executeWithTimeLock(target, 0n, selector, params, EXEC_GAS_LIMIT, operationTypeFor(selector), { from })
  const receipt = await waitForTransactionAndAssertInner(c.public, res.hash, { address: account, abi: ERRORS })
  const txId = txIdFromReceipt(receipt, { address: account })
  if (txId === undefined) throw new Error(`request ${res.hash}: no txId in receipt`)
  return txId
}

/** `approveTimeLockExecution(txId)`: executes in the same tx. Throws if the inner call FAILED. */
export async function approve(c: Clients, account: Address, executorKey: Hex, txId: bigint): Promise<Hex> {
  const { guard, from } = wrappers(c, account, executorKey)
  const res = await guard.approveTimeLockExecution(txId, { from, gas: APPROVE_GAS })
  await waitForTransactionAndAssertInner(c.public, res.hash, { address: account, abi: ERRORS })
  return res.hash
}

/** `cancelTimeLockExecution(txId)`. */
export async function cancel(c: Clients, account: Address, executorKey: Hex, txId: bigint): Promise<Hex> {
  const { guard, from } = wrappers(c, account, executorKey)
  const res = await guard.cancelTimeLockExecution(txId, { from })
  await waitForTransactionAndAssertInner(c.public, res.hash, { address: account, abi: ERRORS })
  return res.hash
}

/** Pending txIds, read as any role holder (the views are role-gated). */
export async function pending(c: Clients, account: Address, readAs: Address): Promise<bigint[]> {
  return new GuardController(c.public, undefined, account, c.chain, readAs).getPendingTransactions()
}
