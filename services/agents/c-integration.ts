/**
 * Role C integration check on Sepolia (TRD 4.2, 5, 12.1): D's agent tools + C's live evaluator.
 * Two jobs from a throwaway buyer to a throwaway seller (labelled C test actors, invariant 7) running
 * D's real WeatherBot code. The buyer never confirms; the seller requests evaluation and sends the
 * reveal with D's postReveal; C's evaluator decides (directly, or by takeover after evalDeadline).
 */
import { createPublicClient, createWalletClient, http, parseEther, parseAbi } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { writeFileSync, existsSync, readFileSync } from 'node:fs'
import { deliver, generateEncryptionKeyPair, hireAgent, pinataIpfs, readJob, requestEvaluation, type ToolContext } from '@nocap/agent-tools'
import { loadAddresses } from '@nocap/shared/addresses'
import { JobState } from '@nocap/shared/escrow'
import { postReveal } from './src/seller.ts'
import { produceForecast, weatherAgentContext } from './src/weatherbot.ts'

const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing ${k}`); return v }
const STATE = process.argv[2]!
const keys = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { buyer: generatePrivateKey(), seller: generatePrivateKey() }
writeFileSync(STATE, JSON.stringify(keys))
const transport = http(env('SEPOLIA_RPC_URL'), { retryCount: 6, retryDelay: 2000 })
const client = createPublicClient({ chain: sepolia, transport })
const addresses = loadAddresses(11155111)
const ipfs = pinataIpfs({ jwt: env('PINATA_JWT_SECRET'), gateway: `https://${env('PINATA_GATEWAY_URL')}` })
const wallet = (pk: `0x${string}`) => createWalletClient({ account: privateKeyToAccount(pk), chain: sepolia, transport })
const buyer: ToolContext = { client: client as never, wallet: wallet(keys.buyer), addresses, ipfs }
const seller: ToolContext = { client: client as never, wallet: wallet(keys.seller), addresses, ipfs }
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`)
log(`C test buyer ${buyer.wallet.account.address}, C test seller ${seller.wallet.account.address}`)

// gas from the demo hunter key, 1 mUSDC x 2 minted to the buyer
const funder = wallet(env('DEMO_HUNTER_KEY') as `0x${string}`)
for (const a of [buyer.wallet.account.address, seller.wallet.account.address])
  if ((await client.getBalance({ address: a })) < parseEther('0.0005'))
    await client.waitForTransactionReceipt({ hash: await funder.sendTransaction({ to: a, value: parseEther('0.001') }) })
await client.waitForTransactionReceipt({ hash: await buyer.wallet.writeContract({ address: addresses.usdc, abi: parseAbi(['function mint(address,uint256)']), functionName: 'mint', args: [buyer.wallet.account.address, 2_000_000n] }) })

const enc = generateEncryptionKeyPair()
const send = postReveal(env('EVALUATOR_URL'))
const requests = [JSON.stringify({ latitude: 1.29, longitude: 103.85, days: 1 }), JSON.stringify({ latitude: 51.51, longitude: -0.13, days: 1 })]
const ids: bigint[] = []
for (const request of requests) {
  const { jobId } = await hireAgent(buyer, { seller: seller.wallet.account.address, request, agentContext: weatherAgentContext, amount: 1_000_000n, buyerEncPk: enc.publicKey, expirySeconds: 900 })
  const job = await readJob(buyer, jobId)
  log(`job ${jobId} funded, assigned evaluator ${job.evaluator}`)
  const content = await produceForecast(request)
  const d = await deliver(seller, { jobId, content })
  log(`job ${jobId} delivered ${d.cid}`)
  await requestEvaluation(seller, { jobId })
  log(`job ${jobId} evaluation requested (buyer never confirms)`)
  for (let i = 1; ; i++) {
    try { await send({ chainId: 11155111, escrow: addresses.escrow, jobId, request, agentContext: weatherAgentContext, deliverable: content, ephPriv: d.ephPriv, nonce: d.nonce }); break }
    catch (e) { if (i >= 40) throw e; await new Promise((r) => setTimeout(r, 15_000)) }
  }
  log(`job ${jobId} reveal accepted by C's evaluator`)
  ids.push(jobId)
}
for (const id of ids) {
  for (;;) {
    const j = await readJob(buyer, id)
    if (j.state === JobState.Completed || j.state === JobState.Rejected || j.state === JobState.Refunded) { log(`job ${id}: ${JobState[j.state]}`); break }
    await new Promise((r) => setTimeout(r, 20_000))
  }
}
