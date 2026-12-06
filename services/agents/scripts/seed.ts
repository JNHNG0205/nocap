// Seeds the PRD 7 scenarios by executing scenarios/manifest.json step by step (README there).
// Re-runnable from scratch: buyers are brand-new wallets every run; stable wallets come from DEMO_MNEMONIC.
//
//   anvil --port 8545          (separate terminal)
//   pnpm --filter @nocap/agents seed            (CHAIN=anvil by default)
//
// Env (services/agents/.env, see .env.example): CHAIN, RPC_URL, DEMO_MNEMONIC, PINATA_JWT, PINATA_GATEWAY,
// EVALUATOR_URL. Keys only ever come from .env; fresh buyer keys are written to .state/.
// Per-chain timing (expiry, watcher margin, polling): scenarios/deadlines.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  erc20Abi,
  http,
  nonceManager,
  parseEventLogs,
  parseUnits,
  toHex,
  type Account,
  type Address,
  type Chain as ViemChain,
  type Hex,
  type TransactionReceipt,
} from 'viem'
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { foundry, sepolia } from 'viem/chains'
import {
  fetchDelivery,
  fsIpfs,
  generateEncryptionKeyPair,
  isStaleRejection,
  pinataIpfs,
  postJobRequest,
  readJob,
  specHash as computeSpecHash,
  untilFresh,
  type DisputeReveal,
  type ToolContext,
} from '@nocap/agent-tools'
import { CHAIN_IDS, loadAddresses, type Addresses, type Chain } from '@nocap/shared/addresses'
import { escrowAbi, JobState, mockUsdcAbi } from '@nocap/shared/escrow'
import { deployLocal } from '../src/deploy-local.js'
import { produceHeadlines, newsAgentContext } from '../src/newsbot.js'
import { seedSellers } from '../src/seed-sellers.js'
import { createSeller, postReveal } from '../src/seller.js'
import { createStandinEvaluator } from '../src/standin-evaluator.js'
import { produceForecast, WEATHER_API_URL, weatherAgentContext } from '../src/weatherbot.js'

const ENV_FILE = new URL('../.env', import.meta.url)
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE)

const CHAIN = (process.env.CHAIN ?? 'anvil') as Chain
if (!(CHAIN in CHAIN_IDS)) fail(`CHAIN must be anvil or sepolia, not ${CHAIN}`) // Tachi: A's contracts/tachi demo covers TRD 12.2
const isAnvil = CHAIN === 'anvil'
const RPC_URL = process.env.RPC_URL || (isAnvil ? 'http://127.0.0.1:8545' : fail('RPC_URL is required off Anvil'))
// On Anvil, stable wallets come from Anvil's public mnemonic at index 100+ (not pre-funded),
// so the faucet is their only gas source, as on Sepolia.
const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk'
const MNEMONIC = process.env.DEMO_MNEMONIC || (isAnvil ? ANVIL_MNEMONIC : fail('DEMO_MNEMONIC is required off Anvil'))
const HD_OFFSET = process.env.DEMO_MNEMONIC ? 0 : 100
type Timing = { blockSeconds?: number; expirySeconds: number; evaluateWhenSecondsLeft: number; pollMs: number; settleTimeoutSeconds: number }
const timing = (JSON.parse(readFileSync(new URL('../scenarios/deadlines.json', import.meta.url), 'utf8')) as Record<string, Timing>)[CHAIN] ?? fail(`no timing for ${CHAIN} in scenarios/deadlines.json`)
const OUTAGE_URL = 'http://127.0.0.1:1/v1/forecast' // induced, labelled outage for scenario 8 (nothing listens on port 1)

function fail(msg: string): never {
  throw new Error(msg)
}
const requireEnv = (name: string) => process.env[name] || fail(`${name} is required off Anvil (services/agents/.env)`)

// ---------- manifest ----------

type Wallet = { id: string; kind: string; hdIndex?: number; fresh?: boolean; count?: number; anvilOnly?: boolean; hubType?: string }
type Step = { do: string; from?: string; to?: string; usd?: number; buyer?: string; seller?: string; count?: number; confirm?: boolean; outage?: boolean; scenario?: number }
const manifest = JSON.parse(readFileSync(new URL('../scenarios/manifest.json', import.meta.url), 'utf8')) as {
  priceUsd: number
  wallets: Wallet[]
  steps: Step[]
}
const usd = (n: number) => parseUnits(String(n), 6)
const PRICE = usd(manifest.priceUsd)
/** Concrete wallet ids for a manifest id: `s3-buyer` with count 4 → s3-buyer-1..4. */
const instances = (id: string): string[] => {
  const w = manifest.wallets.find((w) => w.id === id) ?? fail(`unknown wallet ${id}`)
  return w.count ? Array.from({ length: w.count }, (_, i) => `${id}-${i + 1}`) : [id]
}

// ---------- chain ----------

async function chainSetup(): Promise<{ chain: ViemChain; addresses: Addresses }> {
  if (isAnvil) return { chain: foundry, addresses: { chainId: 31337, escrow: '0x0000000000000000000000000000000000000000', usdc: '0x0000000000000000000000000000000000000000' } }
  return { chain: sepolia, addresses: loadAddresses(CHAIN_IDS[CHAIN]) }
}

// ---------- main ----------

const { chain, addresses: preAddresses } = await chainSetup()
const client = createPublicClient({ chain, transport: http(RPC_URL) })
if ((await client.getChainId()) !== chain.id) fail(`RPC ${RPC_URL} is not chain ${chain.id}`)

const stableAccount = (hd: number) => {
  const pk = mnemonicToAccount(MNEMONIC, { addressIndex: hd + HD_OFFSET }).getHdKey().privateKey!
  return privateKeyToAccount(toHex(pk), { nonceManager })
}
const accounts = new Map<string, Account>()
const freshKeys: Record<string, string> = {}
for (const w of manifest.wallets) {
  if (w.anvilOnly && !isAnvil) continue
  for (const id of instances(w.id)) {
    if (w.fresh) {
      const pk = generatePrivateKey()
      freshKeys[id] = pk
      accounts.set(id, privateKeyToAccount(pk, { nonceManager }))
    } else {
      accounts.set(id, stableAccount(w.hdIndex!))
    }
  }
}
const acct = (id: string) => accounts.get(id) ?? fail(`no account for ${id}`)
const walletFor = (id: string) => createWalletClient({ account: acct(id), chain, transport: http(RPC_URL) })

// Anvil: fresh deploy of A's contracts per run, with the stand-in evaluator as the only approved evaluator.
let addresses = preAddresses
if (isAnvil) {
  const deployer = privateKeyToAccount(toHex(mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 0 }).getHdKey().privateKey!), { nonceManager })
  const { escrow, usdc } = await deployLocal(createWalletClient({ account: deployer, chain, transport: http(RPC_URL) }), client, [acct('evaluator-standin').address])
  addresses = { chainId: chain.id, escrow, usdc } // recorded in the run file only
}

// TRD 3.3: a seller must call requestEvaluation by confirmDeadline, and A's confirm window is fixed at
// deploy (600 s on Sepolia). Buyers get (window - margin) to confirm; sellers' watchers get the margin
// to notice (one poll) and land the transaction (a few blocks).
const confirmWindow = Number(await client.readContract({ address: addresses.escrow, abi: escrowAbi, functionName: 'confirmWindow' }))
const margin = timing.evaluateWhenSecondsLeft
if (margin >= confirmWindow) fail(`deadlines.json: evaluateWhenSecondsLeft ${margin} must be below the escrow's confirmWindow ${confirmWindow}`)
if (margin < timing.pollMs / 1000 + 5 * (timing.blockSeconds ?? 1)) fail(`deadlines.json: evaluateWhenSecondsLeft ${margin} leaves under one poll plus 5 blocks`)
console.log(`confirm window ${confirmWindow}s: buyers have ${confirmWindow - margin}s to confirm, then sellers request evaluation with ${margin}s left`)

const runDir = new URL(`../.state/${CHAIN}-${addresses.escrow}/`, import.meta.url)
mkdirSync(runDir, { recursive: true })
const ipfs = isAnvil
  ? fsIpfs(fileURLToPath(new URL('ipfs/', runDir)))
  : pinataIpfs({ jwt: requireEnv('PINATA_JWT'), gateway: requireEnv('PINATA_GATEWAY') })
const ctx = (id: string): ToolContext => ({ client, wallet: walletFor(id), addresses, ipfs })
const encKeys = new Map<string, ReturnType<typeof generateEncryptionKeyPair>>()
const encKey = (id: string) => encKeys.get(id) ?? encKeys.set(id, generateEncryptionKeyPair()).get(id)!
const log = (m: string) => console.log(m)

// ---------- sellers ----------

let weatherApi = WEATHER_API_URL
// Anvil: the stand-in decides. Sepolia: C's evaluator (docs/sepolia-seeding-checklist.md).
const sendReveal: (r: DisputeReveal) => Promise<void> = isAnvil ? createStandinEvaluator(ctx('evaluator-standin'), log) : postReveal(requireEnv('EVALUATOR_URL'))
const sellerDefs: Record<string, { agentContext: string; produce: (r: string) => Promise<string> }> = {
  weatherbot: { agentContext: weatherAgentContext, produce: (r) => produceForecast(r, weatherApi) },
  newsbot: { agentContext: newsAgentContext, produce: (r) => produceHeadlines(r) },
  ...seedSellers,
}
const endpoints = new Map<string, string>()
const stops: (() => void)[] = []
for (const [id, def] of Object.entries(sellerDefs)) {
  const seller = createSeller({
    name: id,
    ctx: ctx(id),
    agentContext: def.agentContext,
    price: PRICE,
    produce: def.produce,
    stateFile: fileURLToPath(new URL(`sellers/${id}.json`, runDir)),
    evaluateWhenSecondsLeft: timing.evaluateWhenSecondsLeft,
    sendReveal,
    log: (m) => log(`[${id}] ${m}`),
  })
  const server = await seller.listen(0)
  endpoints.set(id, `http://127.0.0.1:${(server.address() as { port: number }).port}`)
  stops.push(seller.startWatcher(timing.pollMs), () => server.close())
}

// Anvil only mines on transactions, so chain time would freeze while sellers wait on confirmDeadline.
// Mine an empty block every 2s so chain time tracks wall-clock, as on a live chain.
if (isAnvil) {
  const tester = createTestClient({ mode: 'anvil', chain, transport: http(RPC_URL) })
  const t = setInterval(() => void tester.mine({ blocks: 1 }).catch(() => {}), 2000)
  stops.push(() => clearInterval(t))
}

// ---------- gas ----------

const txCount = new Map<string, number>()
const bump = (id: string, n = 1) => txCount.set(id, (txCount.get(id) ?? 0) + n)
const approved = new Set<string>()
const spend = new Map<string, number>()
for (const s of manifest.steps) {
  if (s.do === 'mint') bump(s.to!)
  if (s.do === 'transfer') instances(s.to!).forEach(() => bump(s.from!))
  if (s.do === 'jobs') {
    for (const b of instances(s.buyer!)) {
      if (!approved.has(b)) (approved.add(b), bump(b))
      bump(b, s.count! * (s.confirm ? 2 : 1))
      spend.set(b, (spend.get(b) ?? 0) + s.count! * manifest.priceUsd)
      bump(s.seller!, s.count! * (s.confirm ? 1 : 2))
      if (!s.confirm && isAnvil) bump('evaluator-standin', s.count!)
    }
  }
}
const gasPrice = await client.getGasPrice()
const perTx = gasPrice * 2n * 400_000n
const faucet = acct('gas-faucet')
if (isAnvil) {
  const total = [...txCount.values()].reduce((a, n) => a + BigInt(n) * perTx, 0n) + parseUnits('1', 18)
  await createTestClient({ mode: 'anvil', chain, transport: http(RPC_URL) }).setBalance({ address: faucet.address, value: total })
}
log(`gas: ${txCount.size} wallets from gas-faucet ${faucet.address}`)
// One at a time: parallel sends from the one faucet wallet reuse a nonce on Sepolia ("replacement transaction underpriced").
for (const [id, n] of txCount) {
  const hash = await walletFor('gas-faucet').sendTransaction({ to: acct(id).address, value: BigInt(n) * perTx })
  await client.waitForTransactionReceipt({ hash })
}

// ---------- steps ----------

const jobs: { scenario: number; buyer: string; seller: string; jobId: string }[] = []
const cities = [[38.72, -9.14], [51.51, -0.13], [40.71, -74.01], [35.68, 139.69], [-33.87, 151.21]]
const requestFor = (seller: string, i: number) =>
  seller === 'weatherbot'
    ? JSON.stringify({ latitude: cities[i % cities.length][0], longitude: cities[i % cities.length][1], days: 1 })
    : seller === 'newsbot'
      ? JSON.stringify({ count: 3 })
      : JSON.stringify({ text: `NoCap demo job ${i}` })

/** Sends again while a lagging RPC node rejects the write before broadcasting it (stale state, nonce or balance). */
const write = (id: string, w: Record<string, unknown>) => untilFresh(() => walletFor(id).writeContract(w as never), undefined, isStaleRejection)

async function send(id: string, w: Parameters<ReturnType<typeof walletFor>['writeContract']>[0]) {
  const hash = await write(id, w)
  const r = await client.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') fail(`${id}: ${w.functionName} reverted (${hash})`)
}

/**
 * Sends one wallet's transactions back to back without waiting for each receipt; then waits for all of them.
 * Nonces come from the account's nonce manager, which never goes below one it already used, so a lagging
 * node's stale pending count can't reuse the approve's nonce.
 */
async function sendBatch(id: string, writes: Record<string, unknown>[]): Promise<TransactionReceipt[]> {
  const hashes: Hex[] = []
  for (const w of writes) hashes.push(await write(id, w))
  const receipts = await Promise.all(hashes.map((hash) => client.waitForTransactionReceipt({ hash })))
  const bad = receipts.find((r) => r.status !== 'success')
  if (bad) fail(`${id}: batch transaction reverted (${bad.transactionHash})`)
  return receipts
}

/** Runs fn over items, at most `size` at a time (keeps Pinata and the seller's endpoint within limits). */
async function inChunks<T>(items: T[], size: number, fn: (item: T, index: number) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map((x, j) => fn(x, i + j)))
}

async function waitSettled(seller: string) {
  const mine = jobs.filter((j) => j.seller === seller)
  for (let i = 0; ; i++) {
    const states = await Promise.all(mine.map((j) => readJob(ctx(seller), BigInt(j.jobId)).then((x) => x.state)))
    const open = states.filter((s) => s < JobState.Completed).length
    if (!open) return
    if (i % 10 === 0) log(`settle: ${open} ${seller} jobs still open`)
    if (i * timing.pollMs > timing.settleTimeoutSeconds * 1000) fail(`settle: ${open} jobs never settled`)
    await new Promise((r) => setTimeout(r, timing.pollMs))
  }
}

for (const s of manifest.steps) {
  if (s.do === 'gas') continue
  if (s.do === 'mint') {
    log(`mint ${s.usd} → ${s.to}`)
    await send(s.to!, { address: addresses.usdc, abi: mockUsdcAbi, functionName: 'mint', args: [acct(s.to!).address, usd(s.usd!)] } as never)
  }
  if (s.do === 'transfer') {
    log(`transfer ${s.usd} ${s.from} → ${s.to}`)
    for (const to of instances(s.to!)) {
      await send(s.from!, { address: addresses.usdc, abi: erc20Abi, functionName: 'transfer', args: [acct(to).address, usd(s.usd!)] } as never)
    }
  }
  if (s.do === 'jobs') {
    if (s.outage) {
      weatherApi = OUTAGE_URL
      log('scenario 8: WeatherBot data source taken down (induced, labelled outage)')
    }
    log(`scenario ${s.scenario}: ${s.buyer} × ${s.count} ${s.seller} jobs, ${s.confirm ? 'confirming' : 'not confirming'}`)
    await Promise.all(
      instances(s.buyer!).map(async (b) => {
        if (approved.has(b)) {
          approved.delete(b)
          await send(b, { address: addresses.usdc, abi: erc20Abi, functionName: 'approve', args: [addresses.escrow, usd(spend.get(b)!)] } as never)
        }
        // Same effect as hire_agent + confirm_delivery per job, batched so a 40-job buyer takes a few
        // blocks on Sepolia instead of three blocks per job.
        const requests = Array.from({ length: s.count! }, (_, i) => requestFor(s.seller!, i))
        const agentContext = sellerDefs[s.seller!].agentContext
        const expiry = (await client.getBlock()).timestamp + BigInt(timing.expirySeconds)
        const funded = await sendBatch(b, requests.map((r) => ({
          address: addresses.escrow, abi: escrowAbi, functionName: 'fund',
          args: [acct(s.seller!).address, PRICE, expiry, computeSpecHash(r, agentContext), encKey(b).publicKey],
        })))
        const jobIds = funded.map((r) => parseEventLogs({ abi: escrowAbi, eventName: 'JobFunded', logs: r.logs })[0].args.jobId)
        for (const id of jobIds) jobs.push({ scenario: s.scenario!, buyer: b, seller: s.seller!, jobId: id.toString() })
        await inChunks(jobIds, 10, (id, i) => postJobRequest(endpoints.get(s.seller!)!, id, requests[i]))
        // Fetch, check keccak256 against ciphertextHash, decrypt: every buyer takes the data.
        await inChunks(jobIds, 10, (jobId) => fetchDelivery(ctx(b), { jobId, buyerSk: encKey(b).secretKey }))
        if (s.confirm) {
          await sendBatch(b, jobIds.map((id) => ({ address: addresses.escrow, abi: escrowAbi, functionName: 'confirm', args: [id] })))
        }
      }),
    )
    if (s.outage) {
      weatherApi = WEATHER_API_URL
      log('scenario 8: WeatherBot data source restored')
    }
  }
  if (s.do === 'settle') {
    log(`waiting for ${s.seller}'s unconfirmed jobs to be evaluated`)
    await waitSettled(s.seller!)
  }
}

// ---------- check and record ----------

const final = await Promise.all(jobs.map(async (j) => ({ ...j, state: JobState[(await readJob(ctx(j.seller), BigInt(j.jobId))).state] })))
const wb = final.filter((j) => j.seller === 'weatherbot')
const byScenario: Record<number, Record<string, number>> = {}
for (const j of wb) (byScenario[j.scenario] ??= {})[j.state] = (byScenario[j.scenario][j.state] ?? 0) + 1
console.table(byScenario)
const problems = wb.filter((j) => (j.scenario === 8 ? j.state !== 'Rejected' : j.state !== 'Completed'))
log(`WeatherBot: ${wb.length} jobs, $${wb.length * manifest.priceUsd} claimed; ${problems.length} in an unexpected state`)

const pub = {
  chain: CHAIN,
  chainId: addresses.chainId,
  escrow: addresses.escrow,
  usdc: addresses.usdc,
  note: 'All wallets are team-run NoCap demo test actors. Expected labels: scenarios/manifest.json.',
  wallets: Object.fromEntries([...accounts].map(([id, a]) => [id, a.address])),
  hubs: manifest.wallets.filter((w) => w.hubType).map((w) => ({ id: w.id, type: w.hubType, address: acct(w.id).address })),
  seedSellers: ['seed-1', 'seed-2', 'seed-3'].map((id) => ({ id, address: acct(id).address })),
  jobs: final,
}
mkdirSync(new URL('../runs/', import.meta.url), { recursive: true })
writeFileSync(new URL(`../runs/${CHAIN}-${addresses.escrow}.json`, import.meta.url), JSON.stringify(pub, null, 2) + '\n')
writeFileSync(new URL('keys.json', runDir), JSON.stringify({ freshKeys, encKeys: Object.fromEntries(encKeys) }, null, 2))
log(`run file: services/agents/runs/${CHAIN}-${addresses.escrow}.json`)
for (const stop of stops) stop()
process.exit(problems.length ? 1 : 0)
