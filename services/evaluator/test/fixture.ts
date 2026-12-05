import { x25519 } from '@noble/curves/ed25519.js'
import { bytesToHex, hexToBytes, type Hex } from 'viem'
import { ciphertextHash, encryptDelivery, specHash } from '@nocap/shared'
import type { JobView, Reveal } from '../src/types.js'

export const REQUEST = 'Forecast for 東京 tomorrow, °C'
export const AGENT_CONTEXT = JSON.stringify({
  capabilities: ['weather.forecast'],
  outputSchema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: { tempC: { type: 'number' }, city: { type: 'string' } },
    required: ['tempC'],
  },
})
export const DELIVERABLE = '{"tempC":21.5,"city":"東京 ☀️ "}'
export const EPH_PRIV = ('0x' + '11'.repeat(32)) as Hex
export const NONCE = ('0x' + '22'.repeat(24)) as Hex
export const BUYER_PRIV = ('0x' + '33'.repeat(32)) as Hex

/** A job in UnderEvaluation whose on-chain hashes match a seller-encrypted `deliverable`. */
export function makeJob(deliverable = DELIVERABLE, over: Partial<JobView> = {}): { job: JobView; reveal: Reveal } {
  const base = { chainId: 11155111n, escrow: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed' as Hex /* EIP-55 vector, lowercased */, jobId: 7n }
  const buyerPub = x25519.getPublicKey(hexToBytes(BUYER_PRIV))
  const blob = encryptDelivery({
    plaintext: deliverable,
    buyerPub,
    ephPriv: hexToBytes(EPH_PRIV),
    nonce: hexToBytes(NONCE),
    ...base,
  })
  const job: JobView = {
    ...base,
    buyerEncKey: bytesToHex(buyerPub),
    specHash: specHash(REQUEST, AGENT_CONTEXT),
    ciphertextHash: ciphertextHash(blob),
    deliveryCid: 'bafkreiexampledeliverycid',
    assignedEvaluator: '0x000000000000000000000000000000000000a11c',
    evalDeadline: 1_000n,
    finalDeadline: 2_000n,
    state: 2,
    ...over,
  }
  return { job, reveal: { request: REQUEST, agentContext: AGENT_CONTEXT, deliverable, ephPriv: EPH_PRIV, nonce: NONCE } }
}
