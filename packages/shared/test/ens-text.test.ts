import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeFunctionData } from 'viem'
import { agentRegistrationKey, buildSetTextTx, dnsEncode, permissionedResolverAbi } from '../src/ens/index.js'

const RESOLVER = '0x1111111111111111111111111111111111111111'

test('dnsEncode produces DNS wire format', () => {
  // 0a "weatherbot" 05 "nocap" 03 "eth" 00
  assert.equal(dnsEncode('WeatherBot.nocap.eth'), '0x0a77656174686572626f74056e6f6361700365746800')
})

test('single record encodes a direct setText call', () => {
  const tx = buildSetTextTx(RESOLVER, 'weatherbot.nocap.eth', { 'agent-context': 'forecast' })
  assert.equal(tx.to, RESOLVER)
  const { functionName, args } = decodeFunctionData({ abi: permissionedResolverAbi, data: tx.data })
  assert.equal(functionName, 'setText')
  assert.deepEqual(args, [dnsEncode('weatherbot.nocap.eth'), 'agent-context', 'forecast'])
})

test('several records encode one multicall that round-trips', () => {
  const records = { 'agent-context': '{"capabilities":["weather.forecast"]}', 'nocap.enc-pubkey': '0xabc' }
  const tx = buildSetTextTx(RESOLVER, 'weatherbot.nocap.eth', records)
  const outer = decodeFunctionData({ abi: permissionedResolverAbi, data: tx.data })
  assert.equal(outer.functionName, 'multicall')
  const inner = (outer.args[0] as `0x${string}`[]).map((d) => decodeFunctionData({ abi: permissionedResolverAbi, data: d }).args)
  assert.deepEqual(
    inner.map((a) => [a[1], a[2]]),
    Object.entries(records),
  )
})

test('ENSIP-25 key matches the spec example', () => {
  assert.equal(
    agentRegistrationKey('0x000100000101148004A169FB4a3325136EB29fA0ceB6D2e539a432', 167n),
    'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]',
  )
  assert.throws(() => agentRegistrationKey('0x00', 'a]b'))
})

test('parseAgentContext accepts the NoCap shape and rejects anything else', async () => {
  const { parseAgentContext } = await import('../src/ens/index.js')
  const ok = { capabilities: ['weather.forecast'], outputSchema: { type: 'object' }, price: { amount: '1000000', asset: '0xusdc' } }
  assert.deepEqual(parseAgentContext(JSON.stringify(ok)), ok)
  assert.equal(parseAgentContext(null), null)
  assert.equal(parseAgentContext('plain text context'), null)
  assert.equal(parseAgentContext(JSON.stringify({ capabilities: ['x'], outputSchema: {} })), null)
})
