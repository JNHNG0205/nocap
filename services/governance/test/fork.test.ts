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
import { sellerStakeAbi } from '@nocap/shared'
import { startAnvil } from '@nocap/shared/testing'
import { buildPermissionPlan, type PermissionPlan } from '../src/permissions.js'
import {
  FREEZE_BROADCASTER,
  applyPermissionPlan,
  approveFreeze,
  makeClients,
  mintAccount,
  officialFactory,
  readiness,
  requestFreeze,
  roleConfigBatch,
  wrappers,
  type Clients,
} from '../src/account.js'
import { approve, cancel, requestCall } from '../src/actions.js'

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

describe.skipIf(!reachable)('governance on a Sepolia fork (real BasicFactory clone)', () => {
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
  const tokenAbi = () => artifact('MockBurnableToken').abi
  const balance = (a: Address) => c.public.readContract({ address: token, abi: tokenAbi(), functionName: 'balanceOf', args: [a] }) as Promise<bigint>
  const supply = () => c.public.readContract({ address: token, abi: tokenAbi(), functionName: 'totalSupply' }) as Promise<bigint>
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

    token = await deploy('MockBurnableToken')
    // SellerStake(token, governance, bond 1e6, ttl 3 days, withdrawDelay 1 day, slashMultiple 5, challenger 20%)
    stake = await deploy('SellerStake', [token, account, 1_000_000n, BigInt(3 * DAY), BigInt(DAY), 5, 2000])
    stake2 = await deploy('SellerStake', [token, account, 1_000_000n, BigInt(3 * DAY), BigInt(DAY), 5, 2000])

    plan = buildPermissionPlan({ sellerStake: stake }, { evaluator: evaluator.address, admin: admin.address, executor: executor.address })
    configTxs = await applyPermissionPlan(c, account, plan, { ownerKey: owner.key, broadcasterKey: broadcaster.key })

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
    slashTx = await requestCall(c, account, evaluator.key, stake, slashData(challengeId, 25_000_000n))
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

  it('after evm_increaseTime 86400: executor approve → SlashExecuted (hunter +6e6, supply −20e6)', async () => {
    const hunterBefore = await balance(hunter.address)
    const supplyBefore = await supply()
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
    expect(supplyBefore - (await supply())).toBe(20_000_000n)
    expect(await c.public.readContract({ address: stake, abi: sellerStakeAbi, functionName: 'stakeOf', args: [seller.address] })).toBe(25_000_000n)
  })

  it('cancel kills a pending request', async () => {
    await write(hunter.key, stake, sellerStakeAbi, 'submitLink', [seller.address, deployer.address, 'bafy-fake-evidence-2', 1_000_000n])
    const txId = await requestCall(c, account, evaluator.key, stake, slashData(2n, 5_000_000n))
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
    const txId = await requestCall(c, account, admin.key, stake, data)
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
