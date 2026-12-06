// Bloxchain governed account: mint, configure, readiness, freeze (tech doc §7.3).
// Every write waits on waitForTransactionAndAssertInner: a mined Bloxchain tx can still carry a FAILED inner record.
import { createRequire } from 'node:module'
import {
  ALL_ERROR_ABI,
  BasicFactory,
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS,
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardConfigActionType,
  GuardController,
  MetaTransactionBuilder,
  MetaTransactionSigner,
  RUNTIME_RBAC_FUNCTION_SELECTORS,
  RUNTIME_RBAC_OPERATION_TYPES,
  RoleConfigActionType,
  RuntimeRBAC,
  SecureOwnable,
  TxAction,
  basicFactorySendGasLimit,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  flowReadiness,
  formatFlowReadiness,
  getOfficialAddress,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  metaTxDeadlineFor,
  resolveHandlerForSelectors,
  resolveOfficialNetwork,
  roleConfigBatchExecutionParams,
  txIdFromReceipt,
  waitForTransactionAndAssertInner,
  type GuardConfigAction,
  type OfficialAddressesFile,
  type RoleConfigAction,
  type TransactionResult,
} from '@bloxchain/sdk'
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { incompleteFunctions, missingTargets, REQUIRED_TARGETS, type GovernedTargets, type PermissionPlan } from './permissions.js'

export const FREEZE_BROADCASTER: Address = '0x000000000000000000000000000000000000dEaD'
const ERRORS = ALL_ERROR_ABI as unknown as readonly unknown[]

export type Clients = { public: PublicClient; chain: Chain; wallet(key: Hex): WalletClient }
export type ConfigSigners = { ownerKey: Hex; broadcasterKey: Hex }

export function makeClients(rpcUrl: string, chain: Chain = sepolia): Clients {
  const transport = http(rpcUrl)
  return {
    public: createPublicClient({ chain, transport }) as PublicClient,
    chain,
    wallet: (key) => createWalletClient({ account: privateKeyToAccount(key), chain, transport }),
  }
}

const addressOf = (key: Hex): Address => privateKeyToAccount(key).address
const roleHash = (name: string): Hex => keccak256(toBytes(name))
const lower = (a: string) => a.toLowerCase()

/** SDK wrappers bound to the account; the signer key also serves as the sender of role-gated reads. */
export function wrappers(c: Clients, account: Address, key: Hex) {
  const w = c.wallet(key)
  return {
    from: w.account!.address,
    guard: new GuardController(c.public, w, account, c.chain),
    rbac: new RuntimeRBAC(c.public, w, account, c.chain),
    owned: new SecureOwnable(c.public, w, account, c.chain),
  }
}

async function settle(c: Clients, account: Address, res: TransactionResult) {
  return waitForTransactionAndAssertInner(c.public, res.hash, { address: account, abi: ERRORS })
}

function officialNetwork(c: Clients) {
  const file = createRequire(import.meta.url)('@bloxchain/contracts/official-deployed-addresses.json') as OfficialAddressesFile
  return resolveOfficialNetwork(file, c.chain.id)
}

export function officialFactory(c: Clients): Address {
  return getOfficialBasicMint(officialNetwork(c)).factory
}

/** §7.3.1: `BasicFactory.cloneBlox` sent by the owner. Factory address and gas come from the official catalog. Returns the clone and the mint tx hash. */
export async function mintAccount(
  c: Clients,
  keys: { ownerKey: Hex; broadcaster: Address; recovery: Address },
  timeLockSec = 86_400n,
  gas?: bigint,
): Promise<{ account: Address; hash: Hex }> {
  const owner = addressOf(keys.ownerKey)
  if (new Set([owner, keys.broadcaster, keys.recovery].map(lower)).size !== 3) {
    throw new Error('owner, broadcaster and recovery must be three distinct addresses')
  }
  const network = officialNetwork(c)
  const factory = new BasicFactory(c.public, c.wallet(keys.ownerKey), officialFactory(c), c.chain, basicFactorySendGasLimit(network))
  const res = await factory.cloneBlox(
    { initialOwner: owner, broadcaster: keys.broadcaster, recovery: keys.recovery, timeLockPeriodSec: timeLockSec },
    // Sepolia's raised-gas fork: a mint uses ~76.7M gas and public nodes cap eth_call below that, so a given
    // gas limit is sent as-is without the node pre-flight. waitForTransactionAndAssertInner still checks the result.
    gas === undefined ? { from: owner } : { from: owner, gas: gas.toString(), simulationMode: 'skip' as const },
  )
  const receipt = await waitForTransactionAndAssertInner(c.public, res.hash, { abi: ERRORS })
  const account = factory.cloneAddressFromReceipt(receipt)
  if (!account) throw new Error(`mint ${res.hash}: no BloxCloned log`)
  return { account, hash: res.hash }
}

/** §7.2: EVALUATOR/ADMIN/EXECUTOR wallets must not be the owner, a broadcaster or the recovery address. */
export function assertRoleWalletsSeparate(plan: PermissionPlan, core: { owner: Address; broadcasters: Address[]; recovery: Address }): void {
  const named: [string, Address][] = [['owner', core.owner], ...core.broadcasters.map((b): [string, Address] => ['broadcaster', b]), ['recovery', core.recovery]]
  for (const r of plan.roles) {
    const hit = named.find(([, a]) => lower(a) === lower(r.wallet))
    if (hit) throw new Error(`${r.name} wallet ${r.wallet} is the account's ${hit[0]}; role wallets must be separate keys`)
  }
}

/**
 * configure precheck (TRD 9.2–9.3): configure runs once (handler grants can't be re-applied), so every governed
 * target must be given and deployed before any config tx is sent.
 */
export async function assertTargetsDeployed(c: Clients, t: Partial<GovernedTargets>): Promise<Required<GovernedTargets>> {
  const missing = missingTargets(t)
  if (missing.length) throw new Error(`configure precheck: missing target(s): ${missing.join(', ')}`)
  for (const k of REQUIRED_TARGETS) {
    const code = await c.public.getCode({ address: t[k]! })
    if (!code || code === '0x') throw new Error(`configure precheck: ${k} ${t[k]} has no code`)
  }
  return t as Required<GovernedTargets>
}

const registryGovAbi = parseAbi(['function governance() view returns (address)', 'function handedOver() view returns (bool)'])

/**
 * Role A's EvaluatorRegistry moves governance once, by its interim deployer calling `handOverGovernance(account)`.
 * That is not our key: report the exact call and whether it has happened.
 */
export async function registryHandover(c: Clients, registry: Address, account: Address) {
  const [governance, handedOver] = await Promise.all([
    c.public.readContract({ address: registry, abi: registryGovAbi, functionName: 'governance' }),
    c.public.readContract({ address: registry, abi: registryGovAbi, functionName: 'handedOver' }),
  ])
  return {
    governance,
    handedOver,
    done: handedOver && lower(governance) === lower(account),
    call: `cast send ${registry} "handOverGovernance(address)" ${account} --rpc-url $SEPOLIA_RPC_URL --account <registry deployer>`,
  }
}

/** Owner signs a request-and-approve meta-tx for an account config batch; the broadcaster submits it. Returns its tx hash. */
async function configBatch(
  c: Clients,
  account: Address,
  kind: 'guard' | 'role',
  executionParams: Hex,
  s: ConfigSigners,
  gas?: bigint,
): Promise<Hex> {
  const ownerW = c.wallet(s.ownerKey)
  const owner = ownerW.account!.address
  const [handlerSelector, executionSelector, operationType] =
    kind === 'guard'
      ? [GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_META_SELECTOR, GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR, GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH]
      : [RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_META_SELECTOR, RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR, RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH]
  const ownerGuard = new GuardController(c.public, ownerW, account, c.chain)
  const metaTxParams = await ownerGuard.createMetaTxParams(
    account, handlerSelector, TxAction.SIGN_META_REQUEST_AND_APPROVE, await metaTxDeadlineFor(c.public, 3600n), 0n, owner,
  )
  const txParams = MetaTransactionBuilder.createTxParams(owner, account, 0n, 0n, operationType, executionSelector, executionParams)
  const signer = new MetaTransactionSigner(c.public, ownerW, account, c.chain)
  const metaTx = await signer.signMetaTransactionWithWallet(await signer.createUnsignedMetaTransactionForNew(txParams, metaTxParams))

  const bw = c.wallet(s.broadcasterKey)
  const from = bw.account!.address
  // The account catches an inner revert, so eth_estimateGas can settle on a limit at which the inner config work
  // runs out of gas while the outer call "succeeds". On raised-gas Sepolia, pass an explicit limit.
  const send = gas === undefined ? { from } : { from, gas: gas.toString() }
  const res =
    kind === 'guard'
      ? await new GuardController(c.public, bw, account, c.chain).guardConfigBatchRequestAndApprove(metaTx, send)
      : await new RuntimeRBAC(c.public, bw, account, c.chain).roleConfigBatchRequestAndApprove(metaTx, send)
  await settle(c, account, res)
  return res.hash
}

export async function guardConfigBatch(c: Clients, account: Address, actions: GuardConfigAction[], s: ConfigSigners, gas?: bigint): Promise<Hex> {
  const def = getOfficialAddress(officialNetwork(c), 'GuardControllerDefinitions')
  return configBatch(c, account, 'guard', guardConfigBatchExecutionParams(c.public, def, actions), s, gas)
}

export type RoleAction =
  | { kind: 'CREATE_ROLE'; name: string; maxWallets: bigint }
  | { kind: 'ADD_WALLET'; role: Hex; wallet: Address }
  | { kind: 'ADD_FUNCTION_TO_ROLE'; role: Hex; selector: Hex; actions: TxAction[]; handlerForSelectors: Hex[] }

export async function roleConfigBatch(c: Clients, account: Address, actions: RoleAction[], s: ConfigSigners, gas?: bigint): Promise<Hex> {
  const def = getOfficialAddress(officialNetwork(c), 'RuntimeRBACDefinitions')
  const encoded: RoleConfigAction[] = actions.map((a) => {
    switch (a.kind) {
      case 'CREATE_ROLE':
        return { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(c.public, def, a.name, a.maxWallets) }
      case 'ADD_WALLET':
        return { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(c.public, def, a.role, a.wallet) }
      case 'ADD_FUNCTION_TO_ROLE':
        return {
          actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
          data: encodeAddFunctionToRole(c.public, def, a.role, {
            functionSelector: a.selector,
            grantedActionsBitmap: createBitmapFromActions(a.actions),
            handlerForSelectors: a.handlerForSelectors,
          }),
        }
    }
  })
  return configBatch(c, account, 'role', roleConfigBatchExecutionParams(c.public, def, encoded), s, gas)
}

/**
 * §7.3.2: guard batch (REGISTER_FUNCTION, ADD_TARGET_TO_WHITELIST), then role batch (CREATE_ROLE, ADD_WALLET,
 * ADD_FUNCTION_TO_ROLE). Apply once: grants on the built-in handler selectors are not revocable on chain.
 * Refuses a plan missing any of the four targets unless `allowPartial` (test-only).
 * Returns both batches' tx hashes.
 */
export async function applyPermissionPlan(
  c: Clients,
  account: Address,
  plan: PermissionPlan,
  s: ConfigSigners,
  opts: { allowPartial?: boolean; gas?: bigint } = {},
): Promise<{ guardBatch: Hex; roleBatch: Hex }> {
  // Handler grants can't be re-applied, so a partial plan would lock the missing targets out for good.
  const gaps = incompleteFunctions(plan)
  if (gaps.length && !opts.allowPartial) throw new Error(`refusing a partial plan (configure is one-shot); not whitelisted on all targets: ${gaps.join(', ')}`)
  const { owned, guard } = wrappers(c, account, s.ownerKey)
  assertRoleWalletsSeparate(plan, { owner: await owned.owner(), broadcasters: await owned.getBroadcasters(), recovery: await owned.getRecovery() })

  const def = getOfficialAddress(officialNetwork(c), 'GuardControllerDefinitions')
  const guardBatch = await guardConfigBatch(c, account, [
    ...plan.functions.map((f) => ({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(c.public, def, f.signature, f.operationName, f.actions) })),
    ...plan.whitelist.map((w) => ({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(c.public, def, w.selector, w.target) })),
  ], s, opts.gas)

  // Resolve after the guard batch: runtime-registered selectors need handlerForSelectors = [selector] (strict schema).
  const grants: RoleAction[] = []
  for (const g of plan.grants) {
    grants.push({ kind: 'ADD_FUNCTION_TO_ROLE', role: roleHash(g.role), selector: g.selector, actions: g.actions, handlerForSelectors: await resolveHandlerForSelectors(guard, g.selector) })
  }
  const roleBatch = await roleConfigBatch(c, account, [
    ...plan.roles.map((r): RoleAction => ({ kind: 'CREATE_ROLE', name: r.name, maxWallets: BigInt(r.maxWallets) })),
    ...plan.roles.map((r): RoleAction => ({ kind: 'ADD_WALLET', role: roleHash(r.name), wallet: r.wallet })),
    ...grants,
  ], s, opts.gas)
  return { guardBatch, roleBatch }
}

/**
 * flowReadiness for every plan selector, plus the checks it does not make: NoCap roles hold exactly the planned
 * grants and no meta action (bits 3–8), and the owner holds no grant on a target selector. Reads as the owner.
 */
export async function readiness(c: Clients, account: Address, plan: PermissionPlan): Promise<{ ready: boolean; report: string }> {
  const reader = new GuardController(c.public, undefined, account, c.chain)
  reader.setReadSender(await reader.owner())
  const lines: string[] = []
  let ready = true

  const selectors = [...new Set(plan.grants.map((g) => g.selector))]
  for (const selector of selectors) {
    const targets = plan.whitelist.filter((w) => w.selector === selector).map((w) => w.target)
    const r = await flowReadiness(reader, {
      selector,
      targets: targets.length ? targets : [account], // handler selectors are called on the account itself
      accountAddress: account,
      roles: plan.grants.filter((g) => g.selector === selector).map((g) => ({ role: roleHash(g.role), actions: g.actions })),
    })
    ready &&= r.open
    lines.push(formatFlowReadiness(r).replace(/^/, r.open ? '' : 'MISSING '))
  }

  for (const role of plan.roles) {
    const perms = await reader.getActiveRolePermissions(roleHash(role.name))
    const want = new Set(plan.grants.filter((g) => g.role === role.name).map((g) => lower(g.selector)))
    const meta = perms.filter((p) => (Number(p.grantedActionsBitmap) & ~0b111) !== 0)
    const extra = perms.filter((p) => !want.has(lower(p.functionSelector)))
    if (meta.length) lines.push(`${role.name} holds meta actions on ${meta.map((p) => p.functionSelector).join(', ')}`)
    if (extra.length) lines.push(`${role.name} holds unplanned grants on ${extra.map((p) => p.functionSelector).join(', ')}`)
    if (perms.length !== want.size) lines.push(`${role.name} holds ${perms.length} grants, plan has ${want.size}`)
    ready &&= meta.length === 0 && extra.length === 0 && perms.length === want.size
  }
  const targetSelectors = new Set(plan.functions.map((f) => lower(f.selector)))
  const ownerOnTarget = (await reader.getActiveRolePermissions(EngineBlox.OWNER_ROLE)).filter((p) => targetSelectors.has(lower(p.functionSelector)))
  if (ownerOnTarget.length) lines.push(`owner holds target grants: ${ownerOnTarget.map((p) => p.functionSelector).join(', ')}`)
  ready &&= ownerOnTarget.length === 0

  return { ready, report: lines.join('\n') }
}

/** §7.3.3: owner requests the broadcaster swap to 0x…dEaD. Time-locked like any other request. */
export async function requestFreeze(c: Clients, account: Address, ownerKey: Hex): Promise<bigint> {
  const { owned, from } = wrappers(c, account, ownerKey)
  const [current] = await owned.getBroadcasters()
  const receipt = await settle(c, account, await owned.updateBroadcasterRequest(FREEZE_BROADCASTER, current, { from }))
  const txId = txIdFromReceipt(receipt, { address: account })
  if (txId === undefined) throw new Error('freeze request: no txId in receipt')
  return txId
}

/** Returns the approval tx hash. `gas`: explicit limit (raised-gas Sepolia; an estimate can starve the inner call). */
export async function approveFreeze(c: Clients, account: Address, ownerKey: Hex, txId: bigint, gas?: bigint): Promise<Hex> {
  const { owned, from } = wrappers(c, account, ownerKey)
  const res = await owned.updateBroadcasterDelayedApproval(txId, gas === undefined ? { from } : { from, gas: gas.toString() })
  await settle(c, account, res)
  return res.hash
}
