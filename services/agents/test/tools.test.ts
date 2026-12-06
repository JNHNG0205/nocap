import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { claimRefund, confirmDelivery, deliver, generateEncryptionKeyPair, hireAgent, LAG, readJob, type ToolContext } from '@nocap/agent-tools'
import type { Account, Hex } from 'viem'
import { JobState } from '@nocap/shared/escrow'
import { setup, usd } from './setup.js'

let env: Awaited<ReturnType<typeof setup>>
before(async () => {
  env = await setup()
  LAG.delayMs = 10 // genuine reverts below are retried LAG.tries times before they surface
})
after(() => env.anvil.stop())

const agentContext = '{"capabilities":["weather.forecast"]}'

test('hire → deliver → confirm: seller paid, buyer reads the deliverable', async () => {
  const buyer = env.anvil.account(1)
  const seller = env.anvil.account(2)
  const keys = generateEncryptionKeyPair()
  await env.mint(buyer, usd(5))

  const hire = await hireAgent(env.ctx(buyer), { seller: seller.address, request: '{"days":1}', agentContext, amount: usd(1), buyerEncPk: keys.publicKey })
  let job = await readJob(env.ctx(buyer), hire.jobId)
  assert.equal(job.state, JobState.Funded)
  assert.equal(job.specHash, hire.specHash)
  assert.equal(job.buyerEncKey, keys.publicKey) // from JobFunded
  assert.equal(await env.balance(buyer), usd(4))

  const d = await deliver(env.ctx(seller), { jobId: hire.jobId, content: '{"tMax":17}' })
  job = await readJob(env.ctx(buyer), hire.jobId)
  assert.equal(job.state, JobState.Submitted)
  assert.equal(job.ciphertextHash, d.ciphertextHash)

  const c = await confirmDelivery(env.ctx(buyer), { jobId: hire.jobId, buyerSk: keys.secretKey })
  assert.equal(c.content, '{"tMax":17}')
  assert.equal((await readJob(env.ctx(buyer), hire.jobId)).state, JobState.Completed)
  assert.equal(await env.balance(seller), usd(1))
})

test('hire → deliver → no confirm → refund after confirmDeadline', async () => {
  const buyer = env.anvil.account(3)
  const seller = env.anvil.account(4)
  const keys = generateEncryptionKeyPair()
  await env.mint(buyer, usd(1))
  const { jobId } = await hireAgent(env.ctx(buyer), { seller: seller.address, request: 'r', agentContext, amount: usd(1), buyerEncPk: keys.publicKey })
  await deliver(env.ctx(seller), { jobId, content: 'x' })
  await assert.rejects(claimRefund(env.ctx(buyer), { jobId }), /TooEarly/)
  await env.anvil.warp(601) // A's 600 s confirm window
  await claimRefund(env.ctx(seller), { jobId }) // anyone may call; money still goes to the buyer
  assert.equal((await readJob(env.ctx(buyer), jobId)).state, JobState.Refunded)
  assert.equal(await env.balance(buyer), usd(1))
  assert.equal(await env.balance(seller), 0n)
})

test('hire → no delivery → refund after expiry', async () => {
  const buyer = env.anvil.account(5)
  const seller = env.anvil.account(6)
  await env.mint(buyer, usd(1))
  const { jobId } = await hireAgent(env.ctx(buyer), {
    seller: seller.address, request: 'r', agentContext, amount: usd(1), buyerEncPk: generateEncryptionKeyPair().publicKey, expirySeconds: 60,
  })
  await env.anvil.warp(61)
  await assert.rejects(deliver(env.ctx(seller), { jobId, content: 'late' }), /DeadlinePassed/)
  await claimRefund(env.ctx(buyer), { jobId })
  assert.equal(await env.balance(buyer), usd(1))
})

test('deliver refuses a job that is not yours; confirm refuses a tampered blob', async () => {
  const buyer = env.anvil.account(7)
  const seller = env.anvil.account(8)
  const keys = generateEncryptionKeyPair()
  await env.mint(buyer, usd(1))
  const { jobId } = await hireAgent(env.ctx(buyer), { seller: seller.address, request: 'r', agentContext, amount: usd(1), buyerEncPk: keys.publicKey })
  await assert.rejects(deliver(env.ctx(buyer), { jobId, content: 'x' }), /not the seller/)
  const d = await deliver(env.ctx(seller), { jobId, content: 'x' })
  const blob = await env.ipfs.get(d.cid)
  blob[60] ^= 1
  const ipfs = { add: env.ipfs.add, get: async () => blob }
  await assert.rejects(confirmDelivery({ ...env.ctx(buyer), ipfs }, { jobId, buyerSk: keys.secretKey }), /does not match ciphertextHash/)
})

test('readJob finds old events behind a provider that refuses ranges over 100 blocks', async () => {
  const buyer = env.anvil.account(1)
  const seller = env.anvil.account(2)
  const keys = generateEncryptionKeyPair()
  await env.mint(buyer, usd(1))
  const { jobId } = await hireAgent(env.ctx(buyer), { seller: seller.address, request: 'old', agentContext, amount: usd(1), buyerEncPk: keys.publicKey })
  const d = await deliver(env.ctx(seller), { jobId, content: 'x' })
  await env.anvil.testClient.mine({ blocks: 300 }) // anvil_mine slows down sharply with size: 5,000 took ~97 s

  const ranges: bigint[] = []
  const real = env.client
  const capped = {
    ...real,
    request: (async (args: { method: string; params: [{ fromBlock: Hex; toBlock: Hex }] }) => {
      if (args.method === 'eth_getLogs') {
        const span = BigInt(args.params[0].toBlock) - BigInt(args.params[0].fromBlock) + 1n
        ranges.push(span)
        if (span > 100n) throw new Error('block range too large')
      }
      return real.request(args as never)
    }) as typeof real.request,
  } as typeof real
  const job = await readJob({ client: capped, addresses: env.addresses }, jobId)
  assert.equal(job.buyerEncKey, keys.publicKey)
  assert.equal(job.deliveryCid, d.cid)
  // 2000 → 1000 → 500 → 250 → 125 refused (the first ones clamped to the chain's start), 62 accepted,
  // then several 62-block windows back to the job's events.
  assert.ok(ranges.slice(0, 5).every((r) => r > 100n) && ranges[5] === 62n, `windows: ${ranges}`)
  assert.ok(ranges.length > 6 && ranges.slice(5).every((r) => r <= 100n), `windows: ${ranges}`)

  // A deployBlock after the job's events is a configuration error, not a silent empty key.
  const head = await env.client.getBlockNumber()
  await assert.rejects(readJob({ client: real, addresses: { ...env.addresses, deployBlock: Number(head) } }, jobId), /events not found after block/)
})

test('tools wait out an RPC node that has not seen their last transaction yet', async () => {
  // Load-balanced public RPCs (seen on Sepolia): the next `lag` reads go to a node one block behind.
  let lag = 0
  const real = env.client
  const stale = () => lag > 0 && lag-- > 0
  const behind = async () => (await real.getBlockNumber({ cacheTime: 0 })) - 1n
  const client = {
    ...real,
    getBlockNumber: (async (a) => (stale() ? behind() : real.getBlockNumber(a))) as typeof real.getBlockNumber,
    simulateContract: (async (a) => real.simulateContract(stale() ? { ...a, blockNumber: await behind() } : a)) as typeof real.simulateContract,
  } as typeof real
  const ctx = (a: Account): ToolContext => ({ ...env.ctx(a), client })
  const buyer = env.anvil.account(3)
  const seller = env.anvil.account(4)
  const keys = generateEncryptionKeyPair()
  await env.mint(buyer, usd(1))

  lag = 2 // fund is simulated before the approve is visible: ERC20InsufficientAllowance
  const { jobId } = await hireAgent(ctx(buyer), { seller: seller.address, request: 'r', agentContext, amount: usd(1), buyerEncPk: keys.publicKey })
  assert.equal(lag, 0)
  lag = 2 // the seller's node hasn't seen the job yet (state None)
  await deliver(ctx(seller), { jobId, content: 'x' })
  assert.equal(lag, 0)
  lag = 2 // the buyer's node hasn't seen the delivery yet
  assert.equal((await confirmDelivery(ctx(buyer), { jobId, buyerSk: keys.secretKey })).content, 'x')
  assert.equal(lag, 0)
  assert.equal((await readJob(env.ctx(buyer), jobId)).state, JobState.Completed)

  // Bounded: a genuine revert is simulated LAG.tries times, then thrown.
  let sims = 0
  const counting = { ...real, simulateContract: ((a) => (sims++, real.simulateContract(a))) as typeof real.simulateContract } as typeof real
  await assert.rejects(claimRefund({ ...env.ctx(buyer), client: counting }, { jobId }), /WrongState/)
  assert.equal(sims, LAG.tries)
})
