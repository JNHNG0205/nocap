// Regenerates test-vectors/delivery-v1.json (ENCRYPTION.md). Inputs are fixed; only rerun on a format change.
// Usage: pnpm --filter @nocap/shared gen:vectors
import { writeFileSync } from 'node:fs'
import { x25519 } from '@noble/curves/ed25519.js'
import { bytesToHex, hexToBytes, type Address, type Hex } from 'viem'
import { computeSpecHash, deliveryAad, reencryptForVerification } from '../src/delivery/index.js'

const fill = (byte: number, n: number): Hex => bytesToHex(new Uint8Array(n).fill(byte))

const cases = [
  {
    name: 'weather forecast, Sepolia',
    chainId: 11155111,
    escrow: '0x1111111111111111111111111111111111111111' as Address,
    jobId: 5n,
    request: '{"city":"Lisbon","days":1}',
    agentContext: '{"capabilities":["weather.forecast"],"outputSchema":{"type":"object"},"price":{"amount":"1000000","asset":"USDC"}}',
    deliverable: '{"city":"Lisbon","daily":[{"date":"2026-12-06","tMax":17.2,"tMin":11.0,"unit":"°C"}]}',
    buyerSk: fill(0x01, 32),
    ephSk: fill(0x02, 32),
    nonce: fill(0x03, 24),
  },
  {
    name: 'same job id on another chain and escrow',
    chainId: 12345,
    escrow: '0x2222222222222222222222222222222222222222' as Address,
    jobId: 5n,
    request: '{"city":"Lisbon","days":1}',
    agentContext: '{"capabilities":["weather.forecast"],"outputSchema":{"type":"object"},"price":{"amount":"1000000","asset":"USDC"}}',
    deliverable: '{"city":"Lisbon","daily":[{"date":"2026-12-06","tMax":17.2,"tMin":11.0,"unit":"°C"}]}',
    buyerSk: fill(0x01, 32),
    ephSk: fill(0x02, 32),
    nonce: fill(0x03, 24),
  },
]

const vectors = cases.map((c) => {
  const buyerPk = bytesToHex(x25519.getPublicKey(hexToBytes(c.buyerSk)))
  const ref = { chainId: c.chainId, escrow: c.escrow, jobId: c.jobId }
  const { blob, ciphertextHash } = reencryptForVerification({ ...c }, buyerPk, ref)
  return {
    name: c.name,
    input: { ...c, jobId: c.jobId.toString(), buyerPk },
    expected: {
      specHash: computeSpecHash(c.request, c.agentContext),
      aad: bytesToHex(deliveryAad(ref)),
      ephPk: bytesToHex(x25519.getPublicKey(hexToBytes(c.ephSk))),
      blob: bytesToHex(blob),
      ciphertextHash,
    },
  }
})

const out = new URL('../test-vectors/delivery-v1.json', import.meta.url)
writeFileSync(out, JSON.stringify({ format: 'nocap-delivery-v1', note: 'Test-only keys. See ENCRYPTION.md.', vectors }, null, 2) + '\n')
console.log(`wrote ${vectors.length} vectors`)
