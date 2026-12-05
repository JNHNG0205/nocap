import { encodeFunctionData, parseAbi, toHex, type Hex, type PublicClient } from 'viem'
import { normalize, packetToBytes } from 'viem/ens'

// ENSv2 PermissionedResolver setters take a DNS-encoded name, not a namehash.
// Caller needs ROLE_SET_TEXT (root, or scoped to the key via grantSetterRoles).
export const permissionedResolverAbi = parseAbi([
  'function setText(bytes name, string key, string value)',
  'function multicall(bytes[] data) returns (bytes[])',
])

export function dnsEncode(name: string): Hex {
  return toHex(packetToBytes(normalize(name)))
}

export type UnsignedTx = { to: Hex; data: Hex; value: '0' }

// Builds one unsigned tx that sets every record (multicall when more than one).
// Returned unsigned so an agent's own signer, a script or a wallet can send it.
export function buildSetTextTx(resolver: Hex, name: string, records: Record<string, string>): UnsignedTx {
  const dnsName = dnsEncode(name)
  const calls = Object.entries(records).map(([key, value]) =>
    encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setText', args: [dnsName, key, value] }),
  )
  if (calls.length === 0) throw new Error('no records to set')
  const data =
    calls.length === 1
      ? calls[0]
      : encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'multicall', args: [calls] })
  return { to: resolver, data, value: '0' }
}

// Reads text records through the Universal Resolver. Missing records come back as null.
export async function readTextRecords(
  client: PublicClient,
  name: string,
  keys: readonly string[],
): Promise<Record<string, string | null>> {
  const normalized = normalize(name)
  const values = await Promise.all(keys.map((key) => client.getEnsText({ name: normalized, key })))
  return Object.fromEntries(keys.map((key, i) => [key, values[i]]))
}
