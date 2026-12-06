// Time-locked calls through the governed account (tech doc §7.3.4): request → wait 1 day → approve, or cancel.
import {
  ALL_ERROR_ABI,
  GuardController,
  explainError,
  txIdFromReceipt,
  waitForTransactionAndAssertInner,
  type TransactionOptions,
  type TransactionResult,
} from '@bloxchain/sdk'
import { keccak256, size, slice, toBytes, type Address, type Hex } from 'viem'
import { feedbackAbi, seedListAbi, sellerStakeAbi } from '@nocap/shared'
import { wrappers, type Clients } from './account.js'
import { TARGET_FUNCTIONS, selectorOf } from './selectors.js'

const ERRORS = [...(ALL_ERROR_ABI as unknown as readonly unknown[]), ...[...sellerStakeAbi, ...seedListAbi, ...feedbackAbi].filter((x) => x.type === 'error')]

/** Gas the account forwards to the target call. Approve sends this plus overhead, so an estimate can't starve it. */
export const EXEC_GAS_LIMIT = 1_000_000n
const APPROVE_GAS = 3_000_000n
/** Gas for an attempt that must revert on chain. Explicit, because a reverting call can't be estimated. */
export const REJECTED_GAS = 5_000_000n

/** operationType = keccak256(operationName) of the registered function the calldata targets. */
export function operationTypeFor(selector: Hex): Hex {
  const fn = Object.values(TARGET_FUNCTIONS).find((f) => selectorOf(f.signature) === selector)
  if (!fn) throw new Error(`selector ${selector} is not a governed NoCap function`)
  return keccak256(toBytes(fn.operationName))
}

function split(data: Hex) {
  if (size(data) < 4) throw new Error('calldata must start with a 4-byte selector')
  const selector = slice(data, 0, 4)
  return { selector, params: size(data) > 4 ? slice(data, 4) : ('0x' as Hex), operationType: operationTypeFor(selector) }
}

/** `executeWithTimeLock(target, 0, selector, params, gasLimit, operationType)` → txId and the request's tx hash. */
export async function requestCall(c: Clients, account: Address, requesterKey: Hex, target: Address, data: Hex): Promise<{ txId: bigint; hash: Hex }> {
  const { selector, params, operationType } = split(data)
  const { guard, from } = wrappers(c, account, requesterKey)
  const res = await guard.executeWithTimeLock(target, 0n, selector, params, EXEC_GAS_LIMIT, operationType, { from })
  const receipt = await waitForTransactionAndAssertInner(c.public, res.hash, { address: account, abi: ERRORS })
  const txId = txIdFromReceipt(receipt, { address: account })
  if (txId === undefined) throw new Error(`request ${res.hash}: no txId in receipt`)
  return { txId, hash: res.hash }
}

/** `approveTimeLockExecution(txId)`: executes in the same tx. Throws if the inner call FAILED. */
export async function approve(c: Clients, account: Address, executorKey: Hex, txId: bigint, gas = APPROVE_GAS): Promise<Hex> {
  const { guard, from } = wrappers(c, account, executorKey)
  const res = await guard.approveTimeLockExecution(txId, { from, gas })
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

export type Rejection = { hash: Hex; errorName: string; args: unknown }

/**
 * TRD 9.6: a rejected attempt must revert ON CHAIN, so it shows on the explorer. The SDK's pre-flight
 * simulation would stop it locally, so it is skipped and the gas is explicit. The mined tx must have
 * reverted, and not by running out of gas; the reason is decoded by replaying the call at its block.
 */
async function mustRevert(c: Clients, from: Address, gas: bigint, send: (o: TransactionOptions) => Promise<TransactionResult>): Promise<Rejection> {
  const { hash } = await send({ from, gas, simulationMode: 'skip' })
  const receipt = await c.public.waitForTransactionReceipt({ hash })
  if (receipt.status === 'success') throw new Error(`expected an on-chain rejection, but ${hash} succeeded`)
  const tx = await c.public.getTransaction({ hash })
  if (receipt.gasUsed >= tx.gas) throw new Error(`${hash} ran out of gas (${tx.gas}): not a rejection; retry with more gas`)
  try {
    await c.public.call({ account: tx.from, to: tx.to!, data: tx.input, gas: tx.gas, blockNumber: receipt.blockNumber })
  } catch (e) {
    const why = explainError(e, { abi: ERRORS })
    return { hash, errorName: why.errorName ?? 'unknown', args: why.args }
  }
  return { hash, errorName: 'unknown (the replay did not revert)', args: {} }
}

/** Seconds until a pending request's release time (≤ 0: an EXECUTOR approve now would execute). */
export async function secondsToRelease(c: Clients, account: Address, txId: bigint, readAs: Address): Promise<bigint> {
  const { releaseTime } = await new GuardController(c.public, undefined, account, c.chain, readAs).getTransaction(txId)
  return releaseTime - (await c.public.getBlock({ blockTag: 'latest' })).timestamp
}

/** An approve that must be rejected on chain: the EXECUTOR before the release time (`BeforeReleaseTime`), or another role (`NoPermission`). */
export async function attemptApprove(c: Clients, account: Address, key: Hex, txId: bigint, gas = REJECTED_GAS): Promise<Rejection> {
  const { guard, from } = wrappers(c, account, key)
  return mustRevert(c, from, gas, (o) => guard.approveTimeLockExecution(txId, o))
}

/** A request that must be rejected on chain, e.g. ADMIN requesting `executeSlash` (`NoPermission`). */
export async function attemptRequest(c: Clients, account: Address, key: Hex, target: Address, data: Hex, gas = REJECTED_GAS): Promise<Rejection> {
  const { selector, params, operationType } = split(data)
  const { guard, from } = wrappers(c, account, key)
  return mustRevert(c, from, gas, (o) => guard.executeWithTimeLock(target, 0n, selector, params, EXEC_GAS_LIMIT, operationType, o))
}
