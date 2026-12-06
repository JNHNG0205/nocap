// Builders for the ENSv2 setup NoCap needs (TRD 7.1, 7.3). Each returns an unsigned tx.
// ABIs come from ENS's own @ensdomains/ensjs-abi, so no signature here is hand-written.
//
// Ownership model (see docs/ens-notes.md):
//  - The NoCap admin owns nocap.eth and holds every role on its UserRegistry (subregistry for *.nocap.eth).
//  - Each agent gets its own PermissionedResolver. Resolver roles cover every name the resolver serves,
//    so one resolver per agent is the only way to keep the scope to one name. The admin holds all roles.
//  - The agent gets setter roles for its own text keys plus root data/ENSIP-28/31 rights on *its* resolver;
//    the auditor gets setter roles for the three audit keys only.
//  - The agent owns its subname token with roleBitmap 0: it can't repoint its resolver (which would let
//    it fake audit records). The admin keeps the roles to unregister proven fakes (TRD 7.1 pruning).
import { ethRegistrarCommitSnippet, ethRegistrarMakeCommitmentSnippet, ethRegistrarRegisterSnippet } from '@ensdomains/ensjs-abi/v2/ethRegistrar'
import {
  permissionedResolverGrantRootRolesSnippet,
  permissionedResolverGrantSetterRolesSnippet,
  permissionedResolverInitializeSnippet,
  permissionedResolverSetAddressSnippet,
} from '@ensdomains/ensjs-abi/v2/permissionedResolver'
import { userRegistryInitializeSnippet, userRegistryRegisterSnippet, userRegistrySetParentSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry'
import { verifiableFactoryDeployProxySnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory'
import {
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  namehash,
  parseAbi,
  stringToHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from 'viem'
import { ENSV2_SEPOLIA } from './addresses.js'
import { AGENT_TEXT_KEYS, AUDIT_TEXT_KEYS } from './keys.js'
import { dnsEncode, permissionedResolverAbi, type UnsignedTx } from './text.js'

// Every role and every admin role (one bit per nybble). Same layout on registries and resolvers.
export const ALL_ROLES = 0x1111111111111111111111111111111111111111111111111111111111111111n
export const RESOLVER_ROLE_SET_TEXT = 1n << 4n
export const RESOLVER_ROLE_SET_DATA = 1n << 24n

const tx = (to: Address, data: Hex): UnsignedTx => ({ to, data, value: '0' })
const salt = (tag: string, name: string) =>
  BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }], [keccak256(stringToHex(tag)), namehash(name), 0n])))

// Salts are deterministic per name, so the proxy address is predictable (simulate deployProxy to get it)
// and re-running a script can't create a second resolver for the same agent by accident.
export const userRegistrySalt = (parent: string) => salt('UserRegistry', parent)
export const agentResolverSalt = (name: string) => salt('NoCapAgentResolver', name)

function deployProxy(impl: Address, proxySalt: bigint, initData: Hex): UnsignedTx {
  return tx(
    ENSV2_SEPOLIA.verifiableFactory,
    encodeFunctionData({ abi: verifiableFactoryDeployProxySnippet, functionName: 'deployProxy', args: [impl, proxySalt, initData] }),
  )
}

// --- parent (nocap.eth) -------------------------------------------------------

export function mintMockUsdcTx(to: Address, amount: bigint): UnsignedTx {
  const abi = parseAbi(['function mint(address to, uint256 amount)'])
  return tx(ENSV2_SEPOLIA.mockUsdc, encodeFunctionData({ abi, functionName: 'mint', args: [to, amount] }))
}

export function approveRegistrarTx(amount: bigint): UnsignedTx {
  return tx(ENSV2_SEPOLIA.mockUsdc, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [ENSV2_SEPOLIA.ethRegistrar, amount] }))
}

// UserRegistry for *.nocap.eth, admin holds every role.
export function deployUserRegistryTx(parent: string, admin: Address): UnsignedTx {
  const init = encodeFunctionData({ abi: userRegistryInitializeSnippet, functionName: 'initialize', args: [[{ account: admin, roleBitmap: ALL_ROLES }]] })
  return deployProxy(ENSV2_SEPOLIA.userRegistryImpl, userRegistrySalt(parent), init)
}

export type Registration = { label: string; owner: Address; secret: Hex; subregistry: Address; resolver: Address; duration: bigint }

export function commitmentArgs(r: Registration) {
  return [r.label, r.owner, r.secret, r.subregistry, r.resolver, r.duration, zeroHash] as const
}

// makeCommitment is `pure`; call it with readContract to get the hash, then commit.
export const makeCommitmentAbi = ethRegistrarMakeCommitmentSnippet

export function commitTx(commitment: Hex): UnsignedTx {
  return tx(ENSV2_SEPOLIA.ethRegistrar, encodeFunctionData({ abi: ethRegistrarCommitSnippet, functionName: 'commit', args: [commitment] }))
}

export function registerTx(r: Registration): UnsignedTx {
  return tx(
    ENSV2_SEPOLIA.ethRegistrar,
    encodeFunctionData({
      abi: ethRegistrarRegisterSnippet,
      functionName: 'register',
      args: [r.label, r.owner, r.secret, r.subregistry, r.resolver, r.duration, ENSV2_SEPOLIA.mockUsdc, zeroHash],
    }),
  )
}

// Points the UserRegistry back at its parent so nocap.eth's subnames have a canonical name.
export function setParentTx(userRegistry: Address, label: string): UnsignedTx {
  return tx(userRegistry, encodeFunctionData({ abi: userRegistrySetParentSnippet, functionName: 'setParent', args: [ENSV2_SEPOLIA.ethRegistry, label] }))
}

// --- agents (weatherbot.nocap.eth) --------------------------------------------

// One resolver per agent. Its addr record is written by the admin at deploy time, so the agent never
// needs ROLE_SET_ADDRESS. `initialize` runs `calls` with role checks skipped.
export function deployAgentResolverTx(name: string, admin: Address, agent: Address): UnsignedTx {
  const setAddr = encodeFunctionData({ abi: permissionedResolverSetAddressSnippet, functionName: 'setAddress', args: [dnsEncode(name), 60n, agent] })
  const init = encodeFunctionData({
    abi: permissionedResolverInitializeSnippet,
    functionName: 'initialize',
    args: [[{ account: admin, roleBitmap: ALL_ROLES }], [setAddr]],
  })
  return deployProxy(ENSV2_SEPOLIA.permissionedResolverImpl, agentResolverSalt(name), init)
}

// grantSetterRoles takes setter calldata; the name and value inside it are ignored, only the key counts.
function grantTextKeyCall(key: string, account: Address): Hex {
  const setter = encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setText', args: ['0x00', key, ''] })
  return encodeFunctionData({ abi: permissionedResolverGrantSetterRolesSnippet, functionName: 'grantSetterRoles', args: [setter, account] })
}

// Grants several text keys to one account in one multicall.
export function grantTextKeysTx(resolver: Address, account: Address, keys: readonly string[]): UnsignedTx {
  const calls = keys.map((k) => grantTextKeyCall(k, account))
  return tx(resolver, encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'multicall', args: [calls] }))
}

// All the grants an agent's resolver needs, in one tx:
//  agent   → its own text keys + root ROLE_SET_DATA (ENSIP-28 accounts, ENSIP-31 payment-preference)
//  auditor → real-customers, audited-profit, audit-link
export function grantAgentResolverRolesTx(resolver: Address, agent: Address, auditor: Address): UnsignedTx {
  const calls = [
    ...Object.values(AGENT_TEXT_KEYS).map((k) => grantTextKeyCall(k, agent)),
    encodeFunctionData({ abi: permissionedResolverGrantRootRolesSnippet, functionName: 'grantRootRoles', args: [RESOLVER_ROLE_SET_DATA, agent] }),
    ...Object.values(AUDIT_TEXT_KEYS).map((k) => grantTextKeyCall(k, auditor)),
  ]
  return tx(resolver, encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'multicall', args: [calls] }))
}

// Mints label.<parent> to the agent, pointing at its resolver. roleBitmap 0: the agent can't change it.
export function createSubnameTx(userRegistry: Address, label: string, agent: Address, resolver: Address, expiry: bigint): UnsignedTx {
  return tx(
    userRegistry,
    encodeFunctionData({ abi: userRegistryRegisterSnippet, functionName: 'register', args: [label, agent, zeroAddress, resolver, 0n, expiry] }),
  )
}
