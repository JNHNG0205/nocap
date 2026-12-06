// Sepolia-fork integration test (tech doc §7.3, §7.5): a real BasicFactory clone on a fork of Sepolia.
// Read-only fork: nothing is sent to Sepolia itself. Keys are anvil's well-known dev accounts.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createTestClient,
  decodeErrorResult,
  decodeEventLog,
  encodeFunctionData,
  http,
  keccak256,
  toBytes,
  toHex,
  type Address,
  type Hex,
} from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { ALL_ERROR_ABI, EngineBlox, explainError, readInnerOutcomes } from '@bloxchain/sdk'
import { basicFactoryAbi } from '@bloxchain/sdk/abi/BasicFactory'
import { feedbackAbi, seedListAbi, sellerStakeAbi } from '@nocap/shared'
import { startAnvil } from '@nocap/shared/testing'
import { buildPermissionPlan, type PermissionPlan } from '../src/permissions.js'
import {
  FREEZE_BROADCASTER,
  applyPermissionPlan,
  approveFreeze,
  assertTargetsDeployed,
  makeClients,
  mintAccount,
  officialFactory,
  readiness,
  registryHandover,
  requestFreeze,
  roleConfigBatch,
  wrappers,
  type Clients,
} from '../src/account.js'
import { approve, attemptApprove, attemptRequest, cancel, requestCall, secondsToRelease } from '../src/actions.js'
import { slashableAmount, submitChallenge } from '../src/challenge.js'
import { memoryIpfs, stakeSeller, type ToolContext } from '@nocap/agent-tools'
import { linkedBuyer, statementFor } from './statement-fixture.js'

const FORK_URL = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
const DAY = 86_400

async function forkReachable(url: string): Promise<boolean> {
  for (let i = 0; i < 10; i++) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
        signal: AbortSignal.timeout(10_000),
      })
      if (r.ok && (await r.json()).result === '0xaa36a7') return true
    } catch {}
    await new Promise((r) => setTimeout(r, 2000))
  }
  return false
}
const reachable = await forkReachable(FORK_URL)
if (!reachable) console.warn(`fork.test: SKIPPED, cannot reach a Sepolia RPC at ${new URL(FORK_URL).host} (set SEPOLIA_RPC_URL)`)

// anvil's default dev mnemonic: public test keys, never real funds.
const MNEMONIC = 'test test test test test test test test test test test junk'
const dev = (i: number) => {
  const a = mnemonicToAccount(MNEMONIC, { addressIndex: i })
  return { address: a.address, key: toHex(a.getHdKey().privateKey!) as Hex }
}
const owner = dev(0), broadcaster = dev(1), recovery = dev(2)
const evaluator = dev(3), admin = dev(4), executor = dev(5)
const hunter = dev(6), seller = dev(7), deployer = dev(8)

function artifact(name: string): { abi: any; bytecode: Hex } {
  const path = fileURLToPath(new URL(`../../../contracts/out/${name}.sol/${name}.json`, import.meta.url))
  const j = JSON.parse(readFileSync(path, 'utf8'))
  return { abi: j.abi, bytecode: j.bytecode.object }
}

/** The custom-error name and args a rejected promise carries (decoded with the SDK's error table). */
async function revertOf(p: Promise<unknown>): Promise<{ errorName: string; args: Record<string, unknown>; selector?: Hex }> {
  try {
    await p
  } catch (e) {
    const why = explainError(e, { abi: ALL_ERROR_ABI as unknown as readonly unknown[] })
    return { errorName: why.errorName, args: why.args, selector: why.selector }
  }
  throw new Error('expected a revert, but the call succeeded')
}

describe.skipIf(!reachable)('governance on a Sepolia fork (real BasicFactory clone)', { timeout: 120_000 }, () => {
  let anvil: Awaited<ReturnType<typeof startAnvil>>
  let c: Clients
  let test: ReturnType<typeof createTestClient>
  let account: Address
  let mintTx: Hex
  let configTxs: { guardBatch: Hex; roleBatch: Hex }
  let plan: PermissionPlan
  let token: Address, stake: Address, stake2: Address
  let challengeId: bigint

  const warp = async (sec: number) => {
    await test.increaseTime({ seconds: sec })
    await test.mine({ blocks: 1 })
  }
  const deploy = async (name: string, args: unknown[] = []) => {
    const { abi, bytecode } = artifact(name)
    const w = c.wallet(deployer.key)
    const hash = await w.deployContract({ abi, bytecode, args, account: w.account!, chain: c.chain })
    const r = await c.public.waitForTransactionReceipt({ hash })
    return r.contractAddress!
  }
  const write = async (key: Hex, address: Address, abi: any, functionName: string, args: unknown[]) => {
    const w = c.wallet(key)
    const hash = await w.writeContract({ address, abi, functionName, args, account: w.account!, chain: c.chain })
    const r = await c.public.waitForTransactionReceipt({ hash })
    if (r.status !== 'success') throw new Error(`${functionName} reverted`)
  }
  const tokenAbi = () => artifact('MockUSDC').abi
  const balance = (a: Address) => c.public.readContract({ address: token, abi: tokenAbi(), functionName: 'balanceOf', args: [a] }) as Promise<bigint>
  const BURN = '0x000000000000000000000000000000000000dEaD' as Address
  const slashData = (id: bigint, amount: bigint) => encodeFunctionData({ abi: sellerStakeAbi, functionName: 'executeSlash', args: [id, amount] })
  const keys = { ownerKey: owner.key, broadcaster: broadcaster.address, recovery: recovery.address }

  beforeAll(async () => {
    // The fork's first RPC calls can fail transiently (DNS, rate limits): retry the start a few times.
    for (let i = 0; ; i++) {
      try {
        anvil = await startAnvil(['--fork-url', FORK_URL, '--gas-limit', '300000000', '--retries', '10'])
        break
      } catch (e) {
        if (i === 7) throw e
        await new Promise((r) => setTimeout(r, 3000))
      }
    }
    c = makeClients(anvil.url)
    test = createTestClient({ mode: 'anvil', chain: c.chain, transport: http(anvil.url) })
    for (const a of [owner, broadcaster, recovery, evaluator, admin, executor, hunter, seller, deployer]) {
      await test.setBalance({ address: a.address, value: 10n ** 21n })
    }

    const minted = await mintAccount(c, keys)
    account = minted.account
    mintTx = minted.hash

    token = await deploy('MockUSDC')
    // SellerStake(token, governance, bond 1e6, ttl 3 days, withdrawDelay 1 day, slashMultiple 5, challenger 20%)
    stake = await deploy('SellerStake', [token, account, 1_000_000n, BigInt(3 * DAY), BigInt(DAY), 5, 2000])
    stake2 = await deploy('SellerStake', [token, account, 1_000_000n, BigInt(3 * DAY), BigInt(DAY), 5, 2000])

    plan = buildPermissionPlan({ sellerStake: stake }, { evaluator: evaluator.address, admin: admin.address, executor: executor.address })
    // sellerStake-only plan: this suite tests the slash flow, so it opts into a partial plan explicitly.
    configTxs = await applyPermissionPlan(c, account, plan, { ownerKey: owner.key, broadcasterKey: broadcaster.key }, { allowPartial: true })

    const tAbi = tokenAbi()
    await write(deployer.key, token, tAbi, 'mint', [seller.address, 100_000_000n])
    await write(deployer.key, token, tAbi, 'mint', [hunter.address, 10_000_000n])
    for (const who of [seller, hunter]) {
      await write(who.key, token, tAbi, 'approve', [stake, 2n ** 255n])
      await write(who.key, token, tAbi, 'approve', [stake2, 2n ** 255n])
    }
    await write(seller.key, stake, sellerStakeAbi, 'stake', [50_000_000n])
    await write(seller.key, stake2, sellerStakeAbi, 'stake', [50_000_000n])
    await write(hunter.key, stake, sellerStakeAbi, 'submitLink', [seller.address, deployer.address, 'bafy-fake-evidence', 5_000_000n])
    await write(hunter.key, stake2, sellerStakeAbi, 'submitLink', [seller.address, deployer.address, 'bafy-fake-evidence', 5_000_000n])
    challengeId = 1n
  }, 600_000)

  afterAll(async () => {
    await anvil?.stop()
  })

  it('mint and configure return their tx hashes (recorded with explorer links by the CLI)', async () => {
    for (const h of [mintTx, configTxs.guardBatch, configTxs.roleBatch]) {
      expect(h).toMatch(/^0x[0-9a-f]{64}$/)
      expect((await c.public.getTransactionReceipt({ hash: h })).status).toBe('success')
    }
    expect((await c.public.getTransactionReceipt({ hash: mintTx })).to?.toLowerCase()).toBe(officialFactory(c).toLowerCase())
    for (const h of [configTxs.guardBatch, configTxs.roleBatch])
      expect((await c.public.getTransactionReceipt({ hash: h })).to?.toLowerCase()).toBe(account.toLowerCase())
  })

  it('mint with 3600s reverts InvalidTimeLockPeriod (inside the clone; the factory surfaces OperationFailed)', async () => {
    const r = await revertOf(mintAccount(c, keys, 3600n))
    expect(r.errorName).toBe('OperationFailed')
    // BasicFactory swallows the initialize revert, so read the inner one from a call trace.
    const factory = officialFactory(c)
    const data = encodeFunctionData({ abi: basicFactoryAbi, functionName: 'cloneBlox', args: [owner.address, broadcaster.address, recovery.address, 3600n] })
    type Frame = { output?: Hex; error?: string; calls?: Frame[] }
    const trace = (await c.public.request({
      method: 'debug_traceCall' as any,
      params: [{ from: owner.address, to: factory, data, gas: toHex(100_000_000n) }, 'latest', { tracer: 'callTracer' }] as any,
    })) as Frame
    const outputs: Hex[] = []
    const walk = (f: Frame) => { if (f.error && f.output) outputs.push(f.output); f.calls?.forEach(walk) }
    walk(trace)
    const inner = outputs.map((o) => { try { return decodeErrorResult({ abi: ALL_ERROR_ABI as any, data: o }).errorName } catch { return o } })
    expect(inner).toContain('InvalidTimeLockPeriod')
  })

  it('readiness is ready for every selector; no NoCap role holds a meta action; owner has no target grant', async () => {
    const { ready, report } = await readiness(c, account, plan)
    expect(ready, report).toBe(true)
    // Independent on-chain check of the grants (handler grants are not revocable, so they must be exact).
    const { rbac } = wrappers(c, account, owner.key)
    for (const role of plan.roles) {
      const perms = await rbac.getActiveRolePermissions(keccak256(toBytes(role.name)))
      expect(perms.length).toBe(plan.grants.filter((g) => g.role === role.name).length)
      for (const p of perms) expect(Number(p.grantedActionsBitmap) & ~0b111).toBe(0)
    }
    const ownerPerms = await rbac.getActiveRolePermissions(EngineBlox.OWNER_ROLE)
    const targetSelectors = new Set(plan.functions.map((f) => f.selector.toLowerCase()))
    expect(ownerPerms.some((p: any) => targetSelectors.has(p.functionSelector.toLowerCase()))).toBe(false)
  })

  let slashTx: bigint
  it('approve before releaseTime → BeforeReleaseTime', async () => {
    ({ txId: slashTx } = await requestCall(c, account, evaluator.key, stake, slashData(challengeId, 25_000_000n)))
    const r = await revertOf(approve(c, account, executor.key, slashTx))
    expect(r.errorName).toBe('BeforeReleaseTime')
  })

  it('evaluator approve → NoPermission(evaluator)', async () => {
    const r = await revertOf(approve(c, account, evaluator.key, slashTx))
    expect(r.errorName).toBe('NoPermission')
    expect(String(r.args.caller).toLowerCase()).toBe(evaluator.address.toLowerCase())
  })

  it('admin requests executeSlash → NoPermission(admin)', async () => {
    const r = await revertOf(requestCall(c, account, admin.key, stake, slashData(challengeId, 25_000_000n)))
    expect(r.errorName).toBe('NoPermission')
    expect(String(r.args.caller).toLowerCase()).toBe(admin.address.toLowerCase())
  })

  it('request on non-whitelisted SellerStake → TargetNotWhitelisted (at request)', async () => {
    const r = await revertOf(requestCall(c, account, evaluator.key, stake2, slashData(1n, 25_000_000n)))
    expect(r.errorName).toBe('TargetNotWhitelisted')
    expect(String(r.args.target).toLowerCase()).toBe(stake2.toLowerCase())
  })

  it('after evm_increaseTime 86400: executor approve → SlashExecuted (hunter +6e6, BURN +20e6)', async () => {
    const hunterBefore = await balance(hunter.address)
    const burnBefore = await balance(BURN)
    await warp(DAY + 1)
    const hash = await approve(c, account, executor.key, slashTx)
    const receipt = await c.public.getTransactionReceipt({ hash })
    const inner = readInnerOutcomes(receipt, { address: account })
    expect(inner.map((o) => [o.txId, o.statusName])).toEqual([[slashTx, 'COMPLETED']])
    const executed = receipt.logs
      .filter((l) => l.address.toLowerCase() === stake.toLowerCase())
      .map((l) => decodeEventLog({ abi: sellerStakeAbi, data: l.data, topics: l.topics }))
      .find((e) => e.eventName === 'SlashExecuted')
    expect(executed?.args).toMatchObject({ slashed: 25_000_000n, reward: 5_000_000n, burned: 20_000_000n })
    expect((await balance(hunter.address)) - hunterBefore).toBe(6_000_000n)
    expect((await balance(BURN)) - burnBefore).toBe(20_000_000n)
    expect(await c.public.readContract({ address: stake, abi: sellerStakeAbi, functionName: 'stakeOf', args: [seller.address] })).toBe(25_000_000n)
  })

  it('cancel kills a pending request', async () => {
    await write(hunter.key, stake, sellerStakeAbi, 'submitLink', [seller.address, deployer.address, 'bafy-fake-evidence-2', 1_000_000n])
    const { txId } = await requestCall(c, account, evaluator.key, stake, slashData(2n, 5_000_000n))
    await cancel(c, account, executor.key, txId)
    const { guard } = wrappers(c, account, owner.key)
    expect(Number((await guard.getTransaction(txId)).status)).toBe(4) // CANCELLED
    await warp(DAY + 1)
    const r = await revertOf(approve(c, account, executor.key, txId))
    expect(r.errorName).toBe('TransactionStatusMismatch')
    expect(await c.public.readContract({ address: stake, abi: sellerStakeAbi, functionName: 'stakeOf', args: [seller.address] })).toBe(25_000_000n)
  })

  it('rotation: ADMIN requests setGovernance(newAcc), warp, approve → governance == newAcc', async () => {
    const { account: newAcc } = await mintAccount(c, keys)
    expect(newAcc).not.toBe(account)
    const data = encodeFunctionData({ abi: sellerStakeAbi, functionName: 'setGovernance', args: [newAcc] })
    const { txId } = await requestCall(c, account, admin.key, stake, data)
    await warp(DAY + 1)
    await approve(c, account, executor.key, txId)
    expect(await c.public.readContract({ address: stake, abi: sellerStakeAbi, functionName: 'governance' })).toBe(newAcc)
  })

  it('freeze: broadcaster swap to 0x…dEaD is time-locked; afterwards a config batch from the old broadcaster reverts', async () => {
    const txId = await requestFreeze(c, account, owner.key)
    const early = await revertOf(approveFreeze(c, account, owner.key, txId))
    expect(early.errorName).toBe('BeforeReleaseTime')
    await warp(DAY + 1)
    await approveFreeze(c, account, owner.key, txId)
    const { guard } = wrappers(c, account, owner.key)
    expect((await guard.getBroadcasters()).map((a) => a.toLowerCase())).toEqual([FREEZE_BROADCASTER.toLowerCase()])
    const r = await revertOf(
      roleConfigBatch(c, account, [{ kind: 'CREATE_ROLE', name: 'NOCAP_LATE', maxWallets: 1n }], { ownerKey: owner.key, broadcasterKey: broadcaster.key }),
    )
    expect(r.errorName).toBe('NoPermission')
    expect(String(r.args.caller).toLowerCase()).toBe(broadcaster.address.toLowerCase())
  })
})

// TRD 3.6, 6.4, 9.2–9.3: SeedList, Feedback and role A's EvaluatorRegistry join SellerStake in ONE configure run,
// since handler grants can't be re-applied. Its own fork and account, so the slash suite above is untouched.
describe.skipIf(!reachable)('full plan in one configure run: SeedList, Feedback, EvaluatorRegistry', { timeout: 120_000 }, () => {
  let anvil: Awaited<ReturnType<typeof startAnvil>>
  let c: Clients
  let test: ReturnType<typeof createTestClient>
  let account: Address
  let plan: PermissionPlan
  let targets: { sellerStake: Address; evaluatorRegistry: Address; seedList: Address; feedback: Address }
  const approvedEvaluator = dev(9)
  let escrow: Address
  const registryAbi = () => artifact('EvaluatorRegistry').abi

  const warp = async (sec: number) => {
    await test.increaseTime({ seconds: sec })
    await test.mine({ blocks: 1 })
  }
  const deploy = async (name: string, args: unknown[] = []) => {
    const { abi, bytecode } = artifact(name)
    const w = c.wallet(deployer.key)
    const hash = await w.deployContract({ abi, bytecode, args, account: w.account!, chain: c.chain })
    return (await c.public.waitForTransactionReceipt({ hash })).contractAddress!
  }
  const read = (address: Address, abi: any, functionName: string, args: unknown[] = []) =>
    c.public.readContract({ address, abi, functionName, args }) as Promise<any>
  /** Request as `who`, check the early approve is refused, wait the 1-day lock, approve as EXECUTOR. */
  const timeLocked = async (who: { key: Hex }, target: Address, data: Hex) => {
    const { txId } = await requestCall(c, account, who.key, target, data)
    expect((await revertOf(approve(c, account, executor.key, txId))).errorName).toBe('BeforeReleaseTime')
    await warp(DAY + 1)
    const receipt = await c.public.getTransactionReceipt({ hash: await approve(c, account, executor.key, txId) })
    expect(readInnerOutcomes(receipt, { address: account }).map((o) => [o.txId, o.statusName])).toEqual([[txId, 'COMPLETED']])
    return receipt
  }

  beforeAll(async () => {
    for (let i = 0; ; i++) {
      try {
        anvil = await startAnvil(['--fork-url', FORK_URL, '--gas-limit', '300000000', '--retries', '10'])
        break
      } catch (e) {
        if (i === 7) throw e
        await new Promise((r) => setTimeout(r, 3000))
      }
    }
    c = makeClients(anvil.url)
    test = createTestClient({ mode: 'anvil', chain: c.chain, transport: http(anvil.url) })
    for (const a of [owner, broadcaster, recovery, evaluator, admin, executor, deployer]) {
      await test.setBalance({ address: a.address, value: 10n ** 21n })
    }
    account = (await mintAccount(c, { ownerKey: owner.key, broadcaster: broadcaster.address, recovery: recovery.address })).account

    const token = await deploy('MockUSDC')
    // Role A's registry starts under an interim deployer, then hands over once (EvaluatorRegistry.handOverGovernance).
    const registry = await deploy('EvaluatorRegistry', [deployer.address, [approvedEvaluator.address]])
    // Role A's real Escrow: Feedback is bound to the Escrow whose jobIds it records.
    escrow = await deploy('Escrow', [token, registry, BigInt(DAY), BigInt(DAY), BigInt(DAY)])
    targets = {
      sellerStake: await deploy('SellerStake', [token, account, 1_000_000n, BigInt(3 * DAY), BigInt(DAY), 5, 2000]),
      evaluatorRegistry: registry,
      seedList: await deploy('SeedList', [account]),
      feedback: await deploy('Feedback', [account, escrow]),
    }
    expect((await registryHandover(c, registry, account)).done).toBe(false)
    const w = c.wallet(deployer.key)
    const hash = await w.writeContract({ address: registry, abi: registryAbi(), functionName: 'handOverGovernance', args: [account], account: w.account!, chain: c.chain })
    expect((await c.public.waitForTransactionReceipt({ hash })).status).toBe('success')

    await assertTargetsDeployed(c, targets)
    plan = buildPermissionPlan(targets, { evaluator: evaluator.address, admin: admin.address, executor: executor.address })
    await applyPermissionPlan(c, account, plan, { ownerKey: owner.key, broadcasterKey: broadcaster.key })
  }, 600_000)

  afterAll(async () => {
    await anvil?.stop()
  })

  it('configure precheck: refuses a missing target or one without code, before any tx', async () => {
    await expect(assertTargetsDeployed(c, { sellerStake: targets.sellerStake, evaluatorRegistry: targets.evaluatorRegistry })).rejects.toThrow(
      /missing target\(s\): seedList, feedback/,
    )
    await expect(assertTargetsDeployed(c, { ...targets, feedback: '0x00000000000000000000000000000000DeaDBeef' })).rejects.toThrow(/feedback .* has no code/)
  })

  it('registry handover: governance() is the account and the handover is spent', async () => {
    const h = await registryHandover(c, targets.evaluatorRegistry, account)
    expect(h).toMatchObject({ done: true, handedOver: true })
    expect(h.governance.toLowerCase()).toBe(account.toLowerCase())
  })

  it('readiness is ready for the full plan', async () => {
    const { ready, report } = await readiness(c, account, plan)
    expect(ready, report).toBe(true)
  })

  it('ADMIN time-locked SeedList.update executes after 1 day', async () => {
    const h = keccak256(toBytes('seed-list-v1'))
    const receipt = await timeLocked(admin, targets.seedList, encodeFunctionData({ abi: seedListAbi, functionName: 'update', args: [h] }))
    const ev = receipt.logs
      .filter((l) => l.address.toLowerCase() === targets.seedList.toLowerCase())
      .map((l) => decodeEventLog({ abi: seedListAbi, data: l.data, topics: l.topics }))
    expect(ev.map((e) => [e.eventName, e.args])).toEqual([['SeedListUpdated', { version: 1n, previousHash: `0x${'0'.repeat(64)}`, newHash: h }]])
    expect(await read(targets.seedList, seedListAbi, 'seedListHash')).toBe(h)
    expect(await read(targets.seedList, seedListAbi, 'version')).toBe(1n)
  })

  it('EVALUATOR time-locked Feedback.overrideOutcome executes after 1 day', async () => {
    const receipt = await timeLocked(evaluator, targets.feedback, encodeFunctionData({ abi: feedbackAbi, functionName: 'overrideOutcome', args: [7n, 2] }))
    const ev = receipt.logs
      .filter((l) => l.address.toLowerCase() === targets.feedback.toLowerCase())
      .map((l) => decodeEventLog({ abi: feedbackAbi, data: l.data, topics: l.topics }))
    expect(ev.map((e) => [e.eventName, e.args])).toEqual([['FeedbackOverridden', { jobId: 7n, outcome: 2 }]])
    const [outcome, overriddenAt] = await read(targets.feedback, feedbackAbi, 'overrides', [7n])
    expect(outcome).toBe(2)
    expect(overriddenAt).toBeGreaterThan(0n)
    expect((await read(targets.feedback, feedbackAbi, 'escrow')).toLowerCase()).toBe(escrow.toLowerCase())
  })

  it('EVALUATOR time-locked EvaluatorRegistry.remove executes after 1 day', async () => {
    expect(await read(targets.evaluatorRegistry, registryAbi(), 'isApproved', [approvedEvaluator.address])).toBe(true)
    const data = encodeFunctionData({ abi: registryAbi(), functionName: 'remove', args: [approvedEvaluator.address] })
    await timeLocked(evaluator, targets.evaluatorRegistry, data)
    expect(await read(targets.evaluatorRegistry, registryAbi(), 'isApproved', [approvedEvaluator.address])).toBe(false)
  })

  it('ADMIN requests Feedback.overrideOutcome → NoPermission(admin)', async () => {
    const data = encodeFunctionData({ abi: feedbackAbi, functionName: 'overrideOutcome', args: [8n, 1] })
    const r = await revertOf(requestCall(c, account, admin.key, targets.feedback, data))
    expect(r.errorName).toBe('NoPermission')
    expect(String(r.args.caller).toLowerCase()).toBe(admin.address.toLowerCase())
  })

  it('setGovernance is not whitelisted on the EvaluatorRegistry → TargetNotWhitelisted', async () => {
    const data = encodeFunctionData({ abi: seedListAbi, functionName: 'setGovernance', args: [admin.address] })
    const r = await revertOf(requestCall(c, account, admin.key, targets.evaluatorRegistry, data))
    expect(r.errorName).toBe('TargetNotWhitelisted')
  })
})

// PRD 9.3 / 10, TRD 9.6: the demo slash pipeline, end to end, with the same functions the CLI runs.
// stake (D's agent tool) → challenge from a statement's evidence path → EVALUATOR request → early approve
// and wrong-role attempts mined and reverted ON CHAIN → 1-day warp → EXECUTOR approve → burn + bounty.
describe.skipIf(!reachable)('demo slash pipeline: stake → challenge → request → rejected attempts → slash', { timeout: 120_000 }, () => {
  let anvil: Awaited<ReturnType<typeof startAnvil>>
  let c: Clients
  let test: ReturnType<typeof createTestClient>
  let account: Address
  let token: Address, stake: Address
  const linkedBuyerAddr = dev(10).address
  const unknownBuyerAddr = dev(11).address
  const ipfs = memoryIpfs()
  const BURN = '0x000000000000000000000000000000000000dEaD' as Address
  const tokenAbi = () => artifact('MockUSDC').abi
  const balance = (a: Address) => c.public.readContract({ address: token, abi: tokenAbi(), functionName: 'balanceOf', args: [a] }) as Promise<bigint>
  const stakeOf = (a: Address) => c.public.readContract({ address: stake, abi: sellerStakeAbi, functionName: 'stakeOf', args: [a] })
  const statement = () =>
    statementFor(seller.address, [
      linkedBuyer(linkedBuyerAddr, seller.address, 5),
      { ...linkedBuyer(unknownBuyerAddr, seller.address, 3), label: 'unknown', rule: 6, linkType: undefined, evidence: [] },
    ])
  const mint = async (to: Address, amount: bigint) => {
    const w = c.wallet(deployer.key)
    const hash = await w.writeContract({ address: token, abi: tokenAbi(), functionName: 'mint', args: [to, amount], account: w.account!, chain: c.chain })
    expect((await c.public.waitForTransactionReceipt({ hash })).status).toBe('success')
  }
  const mined = async (hash: Hex) => (await c.public.getTransactionReceipt({ hash })).status

  beforeAll(async () => {
    for (let i = 0; ; i++) {
      try {
        anvil = await startAnvil(['--fork-url', FORK_URL, '--gas-limit', '300000000', '--retries', '10'])
        break
      } catch (e) {
        if (i === 7) throw e
        await new Promise((r) => setTimeout(r, 3000))
      }
    }
    c = makeClients(anvil.url)
    test = createTestClient({ mode: 'anvil', chain: c.chain, transport: http(anvil.url) })
    for (const a of [owner, broadcaster, recovery, evaluator, admin, executor, hunter, seller, deployer]) {
      await test.setBalance({ address: a.address, value: 10n ** 21n })
    }
    account = (await mintAccount(c, { ownerKey: owner.key, broadcaster: broadcaster.address, recovery: recovery.address })).account
    const deploy = async (name: string, args: unknown[] = []) => {
      const { abi, bytecode } = artifact(name)
      const w = c.wallet(deployer.key)
      const hash = await w.deployContract({ abi, bytecode, args, account: w.account!, chain: c.chain })
      return (await c.public.waitForTransactionReceipt({ hash })).contractAddress!
    }
    token = await deploy('MockUSDC')
    // The Sepolia SellerStake's values: bond 1 USDC, ttl 3 days, withdrawDelay 1 day, slashMultiple 5, challenger 20%.
    stake = await deploy('SellerStake', [token, account, 1_000_000n, BigInt(3 * DAY), BigInt(DAY), 5, 2000])
    const plan = buildPermissionPlan({ sellerStake: stake }, { evaluator: evaluator.address, admin: admin.address, executor: executor.address })
    await applyPermissionPlan(c, account, plan, { ownerKey: owner.key, broadcasterKey: broadcaster.key }, { allowPartial: true })
    await mint(seller.address, 50_000_000n) // MockUSDC mint is open, as on Sepolia
    await mint(hunter.address, 1_000_000n) // exactly the bond
  }, 600_000)

  afterAll(async () => {
    await anvil?.stop()
  })

  it('seller stakes $50 with the agent tool stakeSeller', async () => {
    const ctx = { client: c.public, wallet: c.wallet(seller.key) } as unknown as Pick<ToolContext, 'client' | 'wallet'>
    const r = await stakeSeller(ctx, { sellerStake: stake, amount: 50_000_000n })
    expect(r.newStake).toBe(50_000_000n)
    expect(r.approveTx).toMatch(/^0x/)
    expect(await stakeOf(seller.address)).toBe(50_000_000n)
  })

  it('challenge refuses an "unknown" buyer before sending anything', async () => {
    const nonce = await c.public.getTransactionCount({ address: hunter.address })
    await expect(submitChallenge(c, hunter.key, stake, statement(), unknownBuyerAddr, ipfs)).rejects.toThrow(/not "linked"/)
    expect(await c.public.getTransactionCount({ address: hunter.address })).toBe(nonce)
  })

  let challengeId: bigint
  it('challenge submits the linked buyer: evidence file pinned, its CID on chain, fakeAmount $5', async () => {
    const r = await submitChallenge(c, hunter.key, stake, statement(), linkedBuyerAddr, ipfs)
    challengeId = r.challengeId
    expect(challengeId).toBe(1n)
    expect(r.fakeAmount).toBe(5_000_000n)
    const receipt = await c.public.getTransactionReceipt({ hash: r.hash })
    const ev = receipt.logs
      .filter((l) => l.address.toLowerCase() === stake.toLowerCase())
      .map((l) => decodeEventLog({ abi: sellerStakeAbi, data: l.data, topics: l.topics }))
      .find((e) => e.eventName === 'LinkSubmitted')
    expect(ev?.args).toMatchObject({ id: 1n, seller: seller.address, buyer: linkedBuyerAddr, challenger: hunter.address, fakeAmount: 5_000_000n, evidenceCid: r.evidenceCid })
    const doc = JSON.parse(new TextDecoder().decode(await ipfs.get(r.evidenceCid)))
    expect(doc).toMatchObject({ kind: 'nocap.link-evidence', buyer: linkedBuyerAddr, label: 'linked', statementHash: statement().statementHash })
    expect(doc.evidence).toEqual(statement().buyers[0].evidence)
    expect(await balance(hunter.address)).toBe(0n) // the bond is held
  })

  let slashTx: bigint
  it('EVALUATOR requests executeSlash for 5 × $5 = $25', async () => {
    const amount = await slashableAmount(c, stake, challengeId, BigInt(DAY))
    expect(amount).toBe(25_000_000n)
    const data = encodeFunctionData({ abi: sellerStakeAbi, functionName: 'executeSlash', args: [challengeId, amount] })
    const r = await requestCall(c, account, evaluator.key, stake, data)
    slashTx = r.txId
    expect(await mined(r.hash)).toBe('success')
    expect(await secondsToRelease(c, account, slashTx, owner.address)).toBeGreaterThan(BigInt(DAY - 60))
  })

  it('EXECUTOR approve before the lock: mined and reverted on chain, BeforeReleaseTime', async () => {
    const r = await attemptApprove(c, account, executor.key, slashTx)
    expect(await mined(r.hash)).toBe('reverted')
    expect(r.errorName).toBe('BeforeReleaseTime')
  })

  it('EVALUATOR approve (wrong role): mined and reverted on chain, NoPermission(evaluator)', async () => {
    const r = await attemptApprove(c, account, evaluator.key, slashTx)
    expect(await mined(r.hash)).toBe('reverted')
    expect(r.errorName).toBe('NoPermission')
    expect(String((r.args as { caller: string }).caller).toLowerCase()).toBe(evaluator.address.toLowerCase())
  })

  it('ADMIN requests executeSlash (wrong role): mined and reverted on chain, NoPermission(admin)', async () => {
    const data = encodeFunctionData({ abi: sellerStakeAbi, functionName: 'executeSlash', args: [challengeId, 25_000_000n] })
    const r = await attemptRequest(c, account, admin.key, stake, data)
    expect(await mined(r.hash)).toBe('reverted')
    expect(r.errorName).toBe('NoPermission')
    expect(String((r.args as { caller: string }).caller).toLowerCase()).toBe(admin.address.toLowerCase())
    expect(await stakeOf(seller.address)).toBe(50_000_000n) // nothing moved
  })

  it('after 1 day, EXECUTOR approves: $25 slashed, $20 to 0x…dEaD, $5 + $1 bond to the challenger', async () => {
    const burnBefore = await balance(BURN)
    await test.increaseTime({ seconds: DAY + 1 })
    await test.mine({ blocks: 1 })
    expect(await secondsToRelease(c, account, slashTx, owner.address)).toBeLessThanOrEqual(0n)
    const hash = await approve(c, account, executor.key, slashTx)
    const receipt = await c.public.getTransactionReceipt({ hash })
    expect(readInnerOutcomes(receipt, { address: account }).map((o) => [o.txId, o.statusName])).toEqual([[slashTx, 'COMPLETED']])
    const executed = receipt.logs
      .filter((l) => l.address.toLowerCase() === stake.toLowerCase())
      .map((l) => decodeEventLog({ abi: sellerStakeAbi, data: l.data, topics: l.topics }))
      .find((e) => e.eventName === 'SlashExecuted')
    expect(executed?.args).toMatchObject({ id: challengeId, seller: seller.address, buyer: linkedBuyerAddr, slashed: 25_000_000n, reward: 5_000_000n, burned: 20_000_000n })
    expect(await balance(hunter.address)).toBe(6_000_000n)
    expect((await balance(BURN)) - burnBefore).toBe(20_000_000n)
    expect(await stakeOf(seller.address)).toBe(25_000_000n)
  })
})
