import { test } from 'node:test'
import assert from 'node:assert/strict'
import { permissionedResolverGrantSetterRolesSnippet, permissionedResolverInitializeSnippet, permissionedResolverSetAddressSnippet } from '@ensdomains/ensjs-abi/v2/permissionedResolver'
import { userRegistryRegisterSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry'
import { verifiableFactoryDeployProxySnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory'
import { decodeFunctionData, getAddress, parseAbi, type Hex } from 'viem'
import {
  AGENT_TEXT_KEYS,
  AUDIT_TEXT_KEYS,
  ALL_ROLES,
  ENSV2_SEPOLIA,
  agentResolverSalt,
  createSubnameTx,
  deployAgentResolverTx,
  grantAgentResolverRolesTx,
  permissionedResolverAbi,
} from '../src/ens/index.js'

const ADMIN = '0x00000000000000000000000000000000000000a1'
const AGENT = '0x00000000000000000000000000000000000000b2'
const AUDITOR = '0x00000000000000000000000000000000000000c3'
const RESOLVER = '0x00000000000000000000000000000000000000d4'
const grantAbi = [...permissionedResolverGrantSetterRolesSnippet, ...parseAbi(['function grantRootRoles(uint256 roleBitmap, address account)'])]

test('agent resolver: admin gets every role, addr record is the agent, salt is per name', () => {
  const t = deployAgentResolverTx('weatherbot.nocap.eth', ADMIN, AGENT)
  assert.equal(t.to, ENSV2_SEPOLIA.verifiableFactory)
  const { args } = decodeFunctionData({ abi: verifiableFactoryDeployProxySnippet, data: t.data })
  assert.equal(args[0], getAddress(ENSV2_SEPOLIA.permissionedResolverImpl))
  assert.equal(args[1], agentResolverSalt('weatherbot.nocap.eth'))
  assert.notEqual(agentResolverSalt('weatherbot.nocap.eth'), agentResolverSalt('newsbot.nocap.eth'))
  const init = decodeFunctionData({ abi: permissionedResolverInitializeSnippet, data: args[2] })
  assert.deepEqual(init.args[0], [{ account: getAddress(ADMIN), roleBitmap: ALL_ROLES }])
  assert.equal(init.args[1].length, 1)
  const setAddr = decodeFunctionData({ abi: permissionedResolverSetAddressSnippet, data: init.args[1][0] })
  assert.deepEqual(setAddr.args.slice(1), [60n, AGENT], 'ETH addr record (coin 60) = agent')
})

test('grants: agent gets only its own text keys, auditor only the audit keys', () => {
  const t = grantAgentResolverRolesTx(RESOLVER, AGENT, AUDITOR)
  const outer = decodeFunctionData({ abi: permissionedResolverAbi, data: t.data })
  const grants = (outer.args[0] as Hex[]).map((d) => decodeFunctionData({ abi: grantAbi, data: d }))
  const textGrants = grants
    .filter((g) => g.functionName === 'grantSetterRoles')
    .map((g) => {
      const [setter, who] = g.args as [Hex, string]
      const key = decodeFunctionData({ abi: permissionedResolverAbi, data: setter }).args[1] as string
      return [key, who.toLowerCase()]
    })
  for (const k of Object.values(AGENT_TEXT_KEYS)) assert.deepEqual(textGrants.find(([key]) => key === k), [k, AGENT])
  for (const k of Object.values(AUDIT_TEXT_KEYS)) assert.deepEqual(textGrants.find(([key]) => key === k), [k, AUDITOR])
  assert.equal(textGrants.filter(([, who]) => who === AGENT).some(([k]) => Object.values(AUDIT_TEXT_KEYS).includes(k as never)), false)
  const root = grants.filter((g) => g.functionName === 'grantRootRoles')
  assert.deepEqual(root.map((g) => g.args), [[1n << 24n, getAddress(AGENT)]], 'only root grant is ROLE_SET_DATA to the agent')
})

test('subname: agent owns it with roleBitmap 0, so it cannot repoint its resolver', () => {
  const t = createSubnameTx('0x00000000000000000000000000000000000000e5', 'weatherbot', AGENT, RESOLVER, 1800000000n)
  const { args } = decodeFunctionData({ abi: userRegistryRegisterSnippet, data: t.data })
  assert.deepEqual(args, ['weatherbot', getAddress(AGENT), '0x0000000000000000000000000000000000000000', getAddress(RESOLVER), 0n, 1800000000n])
})
