import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { claimRefund, confirmDelivery, deliver, hireAgent, readBuyerEncKey, readJob } from '@nocap/agent-tools'
import { generateEncryptionKeyPair } from '@nocap/shared/delivery'
import { JobState } from '@nocap/shared/escrow'
import { toFunctionSelector } from 'viem'
import { setup, usd } from './setup.js'

// The TRD defines no custom errors, so the shared ABI can't name the stub's; match on selectors.
const err = (name: string) => new RegExp(toFunctionSelector(`${name}()`))

let env: Awaited<ReturnType<typeof setup>>
before(async () => {
  env = await setup()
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
  assert.equal(await readBuyerEncKey(env.ctx(seller), job), keys.publicKey) // from fund() calldata, no getJob view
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
  await assert.rejects(claimRefund(env.ctx(buyer), { jobId }), err('TooEarly'))
  await env.anvil.warp(301)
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
  await assert.rejects(deliver(env.ctx(seller), { jobId, content: 'late' }), err('TooLate'))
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
