import { encodeAbiParameters, keccak256, toBytes, type Hex } from 'viem'

/** TRD 4 / role C tech §3.2: keccak256(abi.encode(keccak256(request), keccak256(agentContext))). */
export function specHash(request: string, agentContext: string): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'bytes32' }],
      [keccak256(toBytes(request)), keccak256(toBytes(agentContext))],
    ),
  )
}
