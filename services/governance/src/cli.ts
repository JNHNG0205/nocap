// tsx src/cli.ts <mint|registry-handover|configure|freeze-request|freeze-approve|request-slash|request-call|approve|cancel|status> [args]
// Keys come only from env (.env at the repo root, gitignored). Writes deployments/<network>.json: addresses, txIds, links. Never keys.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { encodeFunctionData, isAddress, isHex, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sellerStakeAbi } from '@nocap/shared'
import { applyPermissionPlan, approveFreeze, assertTargetsDeployed, makeClients, mintAccount, readiness, registryHandover, requestFreeze } from './account.js'
import { approve, cancel, pending, requestCall } from './actions.js'
import { REQUIRED_TARGETS, buildPermissionPlan, type GovernedTargets } from './permissions.js'

const NETWORK = 'sepolia' // governance lives on Sepolia only (TRD 2.1)
const EXPLORER = 'https://sepolia.etherscan.io'
const DEPLOYMENTS = fileURLToPath(new URL(`../deployments/${NETWORK}.json`, import.meta.url))
const ROOT_ENV = fileURLToPath(new URL('../../../.env', import.meta.url))

type Deployment = {
  account?: Address
  owner?: Address
  broadcaster?: Address
  recovery?: Address
  targets?: GovernedTargets
  roles?: { evaluator: Address; admin: Address; executor: Address }
  txs: { action: string; txId?: string; hash?: Hex; explorer?: string }[]
}

function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set (see .env.example)`)
  return v
}
const key = (name: string): Hex => {
  const v = env(name)
  if (!isHex(v) || v.length !== 66) throw new Error(`${name} is not a 32-byte hex private key`)
  return v
}
const addr = (name: string): Address => privateKeyToAccount(key(name)).address
function asAddress(v: string | undefined, what: string): Address {
  if (!v || !isAddress(v)) throw new Error(`${what}: expected an address, got ${v}`)
  return v
}

const load = (): Deployment => (existsSync(DEPLOYMENTS) ? JSON.parse(readFileSync(DEPLOYMENTS, 'utf8')) : { txs: [] })
const save = (d: Deployment) => writeFileSync(DEPLOYMENTS, JSON.stringify(d, null, 2) + '\n')
const record = (d: Deployment, action: string, x: { txId?: bigint; hash?: Hex }) => {
  d.txs.push({ action, txId: x.txId?.toString(), hash: x.hash, explorer: x.hash ? `${EXPLORER}/tx/${x.hash}` : undefined })
  save(d)
  console.log(action, x.txId !== undefined ? `txId=${x.txId}` : '', x.hash ?? '')
}
const needAccount = (d: Deployment) => asAddress(d.account, `account in ${DEPLOYMENTS} (run mint first)`)
/** key=value args, e.g. sellerStake=0x… evaluator=0x… */
const kv = (args: string[]) => Object.fromEntries(args.map((a) => a.split('=', 2) as [string, string]))

async function main() {
  if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV)
  const [cmd, ...args] = process.argv.slice(2)
  const c = makeClients(env('SEPOLIA_RPC_URL'))
  const d = load()

  switch (cmd) {
    case 'mint': {
      // mint [gas=100000000]  On raised-gas Sepolia the mint uses ~76.7M gas, more than public nodes simulate.
      const gas = kv(args).gas
      if (gas !== undefined && !/^\d+$/.test(gas)) throw new Error('gas must be a whole number')
      const ownerKey = key('GOV_OWNER_KEY')
      const k = { ownerKey, broadcaster: addr('GOV_BROADCASTER_KEY'), recovery: addr('GOV_RECOVERY_KEY') }
      const minted = await mintAccount(c, k, 86_400n, gas === undefined ? undefined : BigInt(gas))
      d.account = minted.account
      Object.assign(d, { owner: privateKeyToAccount(ownerKey).address, broadcaster: k.broadcaster, recovery: k.recovery })
      record(d, 'mint', { hash: minted.hash })
      console.log('account', d.account, `${EXPLORER}/address/${d.account}`)
      break
    }
    case 'registry-handover': {
      // registry-handover evaluatorRegistry=0x…  Role A's deployer, not us, calls handOverGovernance(account) once.
      const registry = asAddress(kv(args).evaluatorRegistry ?? d.targets?.evaluatorRegistry, 'evaluatorRegistry')
      const h = await registryHandover(c, registry, needAccount(d))
      console.log(`governance=${h.governance} handedOver=${h.handedOver}`)
      if (h.done) console.log('handover done: the registry is governed by the account')
      else {
        console.log(`NOT DONE. Role A's registry deployer must run:\n  ${h.call}\nthen re-run registry-handover to verify.`)
        process.exitCode = 1
      }
      break
    }
    case 'configure': {
      // configure sellerStake=0x… evaluatorRegistry=0x… seedList=0x… feedback=0x… [evaluator=0x… admin=0x… executor=0x…]
      // ONE run with all four targets: handler grants can't be re-applied (TRD 9.2–9.3). Prechecked before any tx.
      // Role wallets default to the addresses of GOV_EVALUATOR_KEY / GOV_ADMIN_KEY / GOV_EXECUTOR_KEY.
      // [gas=60000000]: explicit limit per batch (raised-gas Sepolia; the node's estimate starves the inner call).
      const a = kv(args)
      if (a.gas !== undefined && !/^\d+$/.test(a.gas)) throw new Error('gas must be a whole number')
      const given: Partial<GovernedTargets> = {}
      for (const t of REQUIRED_TARGETS) if (a[t] ?? d.targets?.[t]) given[t] = asAddress(a[t] ?? d.targets?.[t], t)
      const targets = await assertTargetsDeployed(c, given)
      const roles = {
        evaluator: a.evaluator ? asAddress(a.evaluator, 'evaluator') : addr('GOV_EVALUATOR_KEY'),
        admin: a.admin ? asAddress(a.admin, 'admin') : addr('GOV_ADMIN_KEY'),
        executor: a.executor ? asAddress(a.executor, 'executor') : addr('GOV_EXECUTOR_KEY'),
      }
      const account = needAccount(d)
      const h = await registryHandover(c, targets.evaluatorRegistry, account)
      if (!h.done) console.warn(`note: registry handover not done yet (registry add/remove will fail until then):\n  ${h.call}`)
      const plan = buildPermissionPlan(targets, roles)
      const txs = await applyPermissionPlan(c, account, plan, { ownerKey: key('GOV_OWNER_KEY'), broadcasterKey: key('GOV_BROADCASTER_KEY') }, { gas: a.gas === undefined ? undefined : BigInt(a.gas) })
      Object.assign(d, { targets, roles })
      record(d, 'configure:guard-batch', { hash: txs.guardBatch })
      record(d, 'configure:role-batch', { hash: txs.roleBatch })
      const r = await readiness(c, account, plan)
      console.log(r.report)
      if (!r.ready) process.exitCode = 1
      break
    }
    case 'freeze-request':
      record(d, 'freeze-request', { txId: await requestFreeze(c, needAccount(d), key('GOV_OWNER_KEY')) })
      break
    case 'freeze-approve':
      await approveFreeze(c, needAccount(d), key('GOV_OWNER_KEY'), BigInt(args[0]))
      record(d, 'freeze-approve', { txId: BigInt(args[0]) })
      break
    case 'request-slash': {
      // request-slash <challengeId> <amount>
      const data = encodeFunctionData({ abi: sellerStakeAbi, functionName: 'executeSlash', args: [BigInt(args[0]), BigInt(args[1])] })
      const target = asAddress(d.targets?.sellerStake, 'targets.sellerStake (run configure first)')
      record(d, 'request-slash', { txId: await requestCall(c, needAccount(d), key('GOV_EVALUATOR_KEY'), target, data) })
      break
    }
    case 'request-call': {
      // request-call <evaluator|admin> <target> <calldata>
      const roleKey = { evaluator: 'GOV_EVALUATOR_KEY', admin: 'GOV_ADMIN_KEY' }[args[0]]
      if (!roleKey || !isHex(args[2])) throw new Error('usage: request-call <evaluator|admin> <target> <calldata>')
      record(d, `request-call:${args[0]}`, { txId: await requestCall(c, needAccount(d), key(roleKey), asAddress(args[1], 'target'), args[2]) })
      break
    }
    case 'approve':
      record(d, 'approve', { txId: BigInt(args[0]), hash: await approve(c, needAccount(d), key('GOV_EXECUTOR_KEY'), BigInt(args[0])) })
      break
    case 'cancel':
      record(d, 'cancel', { txId: BigInt(args[0]), hash: await cancel(c, needAccount(d), key('GOV_EXECUTOR_KEY'), BigInt(args[0])) })
      break
    case 'status': {
      const account = needAccount(d)
      if (d.targets && d.roles) console.log((await readiness(c, account, buildPermissionPlan(d.targets, d.roles))).report)
      console.log('pending txIds:', (await pending(c, account, asAddress(d.owner, 'owner'))).join(', ') || 'none')
      break
    }
    default:
      throw new Error('usage: tsx src/cli.ts <mint|registry-handover|configure|freeze-request|freeze-approve|request-slash|request-call|approve|cancel|status>')
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
