import assert from 'node:assert/strict'
import { test } from 'node:test'
import { discoverAgents } from '../src/teammates.js'

const ctx = (caps: string[]) => JSON.stringify({ capabilities: caps, outputSchema: { type: 'object' }, price: { amount: '1000000', asset: 'mUSDC' } })
// A fake ENS: name -> text records. Missing records read as null, like viem's getEnsText.
const ens: Record<string, Record<string, string>> = {
  'weatherbot.nocap.eth': { 'agent-context': ctx(['weather.forecast']), 'real-customers': '2', 'audited-profit': '2000000' },
  'rival.nocap.eth': { 'agent-context': ctx(['weather.forecast']) }, // never audited
  'newsbot.nocap.eth': { 'agent-context': ctx(['news.headlines']), 'real-customers': '5' },
  'broken.nocap.eth': { 'agent-context': '{not json' },
}
const client = { getEnsText: async ({ name, key }: { name: string; key: string }) => ens[name]?.[key] ?? null }
const names = Object.keys(ens)

test('discover_agents filters by capability and reads the audit records', async () => {
  const found = await discoverAgents(client as never, { names, capability: 'weather.forecast' })
  assert.deepEqual(found.map((a) => [a.name, a.realCustomers]), [['weatherbot.nocap.eth', 2], ['rival.nocap.eth', null]])
  assert.equal(found[0].auditedProfit, '2000000')
})

test('discover_agents with minRealCustomers drops unaudited and smaller sellers', async () => {
  const found = await discoverAgents(client as never, { names, capability: 'weather.forecast', minRealCustomers: 1 })
  assert.deepEqual(found.map((a) => a.name), ['weatherbot.nocap.eth'])
  assert.deepEqual(await discoverAgents(client as never, { names, capability: 'weather.forecast', minRealCustomers: 3 }), [])
})
