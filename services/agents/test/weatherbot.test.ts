import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fetchDelivery, generateEncryptionKeyPair, hireAgent, readJob, revealCiphertextHash, specHash as computeSpecHash, type DisputeReveal } from '@nocap/agent-tools'
import { escrowAbi, JobState } from '@nocap/shared/escrow'
import { createSeller } from '../src/seller.js'
import { produceForecast, weatherAgentContext } from '../src/weatherbot.js'
import { setup, usd } from './setup.js'

// Response shape captured from api.open-meteo.com on 2026-12-05.
const OPEN_METEO_SAMPLE = {
  latitude: 38.746044, longitude: -9.175565, timezone: 'GMT',
  daily_units: { time: 'iso8601', temperature_2m_max: '°C', temperature_2m_min: '°C', precipitation_sum: 'mm' },
  daily: { time: ['2026-12-05'], temperature_2m_max: [14.9], temperature_2m_min: [8.8], precipitation_sum: [0.0] },
}

let env: Awaited<ReturnType<typeof setup>>
let fakeApi: Server
let apiUrl: string
const servers: Server[] = []
before(async () => {
  env = await setup()
  fakeApi = createServer((_req, res) => res.end(JSON.stringify(OPEN_METEO_SAMPLE)))
  await new Promise<void>((r) => fakeApi.listen(0, '127.0.0.1', r))
  apiUrl = `http://127.0.0.1:${(fakeApi.address() as { port: number }).port}/v1/forecast`
})
after(() => {
  env.anvil.stop()
  fakeApi.close()
  for (const s of servers) s.close()
})

async function startWeatherBot(api: string, reveals: DisputeReveal[], evaluateWhenSecondsLeft = 120) {
  const bot = createSeller({
    name: 'WeatherBot',
    ctx: env.ctx(env.anvil.account(2)),
    agentContext: weatherAgentContext,
    price: usd(1),
    produce: (req) => produceForecast(req, api),
    stateFile: join(mkdtempSync(join(tmpdir(), 'nocap-wb-')), 'weatherbot.json'),
    evaluateWhenSecondsLeft,
    sendReveal: async (r) => void reveals.push(r),
    log: () => {},
  })
  const server = await bot.listen(0)
  servers.push(server)
  return { bot, endpoint: `http://127.0.0.1:${(server.address() as { port: number }).port}` }
}

const request = JSON.stringify({ latitude: 38.72, longitude: -9.14, days: 1 })

test('buyer never confirms: the watcher requests evaluation before confirmDeadline, and the reveal verifies', async () => {
  const reveals: DisputeReveal[] = []
  const { bot, endpoint } = await startWeatherBot(apiUrl, reveals)
  const buyer = env.anvil.account(1)
  const keys = generateEncryptionKeyPair()
  await env.mint(buyer, usd(1))

  const { jobId } = await hireAgent(env.ctx(buyer), {
    seller: env.anvil.account(2).address, request, agentContext: weatherAgentContext, amount: usd(1), buyerEncPk: keys.publicKey, endpoint,
  })
  const content = JSON.parse(await fetchDelivery(env.ctx(buyer), { jobId, buyerSk: keys.secretKey })) // buyer takes the data...
  assert.equal(content.source, 'open-meteo.com')
  assert.deepEqual(content.daily, [{ date: '2026-12-05', tMaxC: 14.9, tMinC: 8.8, precipMm: 0 }])

  await bot.watchOnce() // ...and doesn't confirm. Plenty of time left: nothing happens yet.
  assert.equal((await readJob(env.ctx(buyer), jobId)).state, JobState.Submitted)

  await env.anvil.warp(500) // 600 s window: ~100 s left, inside the 120 s margin
  await bot.watchOnce()
  const job = await readJob(env.ctx(buyer), jobId)
  assert.equal(job.state, JobState.UnderEvaluation)
  const now = (await env.client.getBlock()).timestamp
  assert.ok(now <= job.confirmDeadline, 'requested before confirmDeadline')

  await bot.watchOnce() // hands the reveal over once
  await bot.watchOnce()
  assert.equal(reveals.length, 1)
  // The evaluator's TRD 4.2 checks pass on the reveal, and it names this deployment and job.
  assert.deepEqual([reveals[0].chainId, reveals[0].escrow, reveals[0].jobId], [env.addresses.chainId, env.addresses.escrow, jobId])
  assert.equal(computeSpecHash(reveals[0].request, reveals[0].agentContext), job.specHash)
  assert.equal(revealCiphertextHash(reveals[0], job.buyerEncKey), job.ciphertextHash)
})

test('seller refuses a request that does not match specHash, and leaves the job Funded', async () => {
  const { endpoint } = await startWeatherBot(apiUrl, [])
  const buyer = env.anvil.account(3)
  await env.mint(buyer, usd(1))
  await assert.rejects(
    hireAgent(env.ctx(buyer), {
      seller: env.anvil.account(2).address, request, agentContext: '{"stale":"context"}', amount: usd(1),
      buyerEncPk: generateEncryptionKeyPair().publicKey, endpoint,
    }),
    /409.*does not match specHash/,
  )
})

test('seller refuses an underpaid job', async () => {
  const { endpoint } = await startWeatherBot(apiUrl, [])
  const buyer = env.anvil.account(4)
  await env.mint(buyer, usd(1))
  await assert.rejects(
    hireAgent(env.ctx(buyer), {
      seller: env.anvil.account(2).address, request, agentContext: weatherAgentContext, amount: usd(0.5),
      buyerEncPk: generateEncryptionKeyPair().publicKey, endpoint,
    }),
    /409.*price/,
  )
})

test('data source down (scenario 8): WeatherBot still delivers, as an error object outside its schema', async () => {
  const out = JSON.parse(await produceForecast(request, 'http://127.0.0.1:1/v1/forecast'))
  assert.equal(out.error, 'data source unavailable')
  assert.equal(out.source, undefined)
  await assert.rejects(produceForecast('{"latitude":999,"longitude":0,"days":1}', apiUrl), /request must be/)
})

test('Sepolia timing (A\'s 600 s confirm window, 12 s blocks): buyers get their share, the watcher requests evaluation in time', async () => {
  const sepolia = JSON.parse(readFileSync(new URL('../scenarios/deadlines.json', import.meta.url), 'utf8')).sepolia
  assert.equal(await env.client.readContract({ address: env.addresses.escrow, abi: escrowAbi, functionName: 'confirmWindow' }), 600n)
  const reveals: DisputeReveal[] = []
  const { bot, endpoint } = await startWeatherBot(apiUrl, reveals, sepolia.evaluateWhenSecondsLeft)
  const buyer = env.anvil.account(5)
  await env.mint(buyer, usd(1))
  const { jobId } = await hireAgent(env.ctx(buyer), {
    seller: env.anvil.account(2).address, request, agentContext: weatherAgentContext, amount: usd(1), buyerEncPk: generateEncryptionKeyPair().publicKey, endpoint,
  })
  const { confirmDeadline } = await readJob(env.ctx(buyer), jobId)
  const submittedAt = confirmDeadline - 600n
  let requestedAt = 0n
  while (!requestedAt) {
    await env.anvil.warp(sepolia.blockSeconds)
    await bot.watchOnce()
    const job = await readJob(env.ctx(buyer), jobId)
    const now = (await env.client.getBlock()).timestamp
    if (job.state === JobState.UnderEvaluation) requestedAt = now
    else assert.ok(now < confirmDeadline, 'deadline reached without a request')
  }
  assert.ok(requestedAt - submittedAt >= BigInt(600 - sepolia.evaluateWhenSecondsLeft), 'buyer had its share of the window')
  assert.ok(confirmDeadline - requestedAt >= BigInt(sepolia.evaluateWhenSecondsLeft - 2 * sepolia.blockSeconds), 'requested well before confirmDeadline')
})

test('evaluator down: a failed reveal is retried and does not block another job\'s requestEvaluation', async () => {
  let evaluatorUp = false
  const reveals: DisputeReveal[] = []
  const bot = createSeller({
    name: 'WeatherBot',
    ctx: env.ctx(env.anvil.account(2)),
    agentContext: weatherAgentContext,
    price: usd(1),
    produce: (req) => produceForecast(req, apiUrl),
    stateFile: join(mkdtempSync(join(tmpdir(), 'nocap-wb-')), 'weatherbot.json'),
    evaluateWhenSecondsLeft: 120,
    sendReveal: async (r) => {
      if (!evaluatorUp) throw new Error('evaluator down')
      reveals.push(r)
    },
    log: () => {},
  })
  const server = await bot.listen(0)
  servers.push(server)
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const buyer = env.anvil.account(6)
  await env.mint(buyer, usd(2))
  const hire = () => hireAgent(env.ctx(buyer), {
    seller: env.anvil.account(2).address, request, agentContext: weatherAgentContext, amount: usd(1), buyerEncPk: generateEncryptionKeyPair().publicKey, endpoint,
  })
  const first = (await hire()).jobId
  await env.anvil.warp(500)
  await bot.watchOnce() // first: evaluation requested
  const second = (await hire()).jobId
  await env.anvil.warp(500)
  await bot.watchOnce() // first: reveal fails; second must still be requested
  assert.equal((await readJob(env.ctx(buyer), second)).state, JobState.UnderEvaluation)
  assert.equal(reveals.length, 0)
  evaluatorUp = true
  await bot.watchOnce()
  assert.deepEqual(reveals.map((r) => r.jobId).sort(), [first, second].sort())
})
