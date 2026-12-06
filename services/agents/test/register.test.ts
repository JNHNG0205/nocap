// register_agent on Anvil against IdentityRegistryLite (same selectors and events as the official ERC-8004 one).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { hexToString } from 'viem'
import { registerAgent } from '@nocap/agent-tools'
import { artifact } from '../src/deploy-local.js'
import { weatherAgentContext } from '../src/weatherbot.js'
import { setup } from './setup.js'

let env: Awaited<ReturnType<typeof setup>>
let registry: `0x${string}`
before(async () => {
  env = await setup()
  const { abi, bytecode } = artifact('IdentityRegistryLite')
  const hash = await env.anvil.wallet(env.anvil.account(0)).deployContract({ abi, bytecode, account: env.anvil.account(0), chain: undefined })
  registry = (await env.client.waitForTransactionReceipt({ hash })).contractAddress!
})
after(() => env.anvil.stop())

test('register_agent: ERC-8004 identity owned by the agent, agent-context as metadata, fresh encryption key', async () => {
  const agent = env.anvil.account(4)
  const ctx = { ...env.ctx(agent), addresses: { ...env.addresses, identityRegistry: registry } }
  const r = await registerAgent(ctx, { agentURI: 'nocap://weatherbot', agentContext: weatherAgentContext })
  const { abi } = artifact('IdentityRegistryLite')
  const read = (functionName: string, args: unknown[]) => env.client.readContract({ address: registry, abi, functionName, args })
  assert.equal(await read('ownerOf', [r.agentId]), agent.address)
  assert.equal(hexToString((await read('getMetadata', [r.agentId, 'agent-context'])) as `0x${string}`), weatherAgentContext)
  assert.match(r.encryption.publicKey, /^0x[0-9a-f]{64}$/)
  assert.equal(r.ensTx, undefined) // no ensName: the Tachi path (TRD 2.1)
})

test('register_agent refuses an agent-context without capabilities, outputSchema and price', async () => {
  const ctx = { ...env.ctx(env.anvil.account(5)), addresses: { ...env.addresses, identityRegistry: registry } }
  await assert.rejects(registerAgent(ctx, { agentURI: 'x', agentContext: '{"capabilities":["a"]}' }), /TRD 7.2/)
})
