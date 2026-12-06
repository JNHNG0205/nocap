// A TRD 6.7 statement for tests: the shape role B's auditor publishes, hashed the same way (keccak256 of the
// canonical JSON of everything but statementHash, generatedAt and auditorSignature). Test data only.
import { keccak256, stringToBytes, type Address } from 'viem'
import { canonicalJson, type Statement, type StatementBuyer, type StatementContent } from '@nocap/shared'

export function statementFor(seller: Address, buyers: StatementBuyer[], chainId = 11155111): Statement {
  const content: StatementContent = {
    seller,
    ensName: null,
    chainId,
    period: { fromBlock: 1, toBlock: 2 },
    config: {},
    hubListHash: `0x${'11'.repeat(32)}`,
    seedListHash: `0x${'22'.repeat(32)}`,
    auditorVersion: 'test',
    totals: { claimed: 0, refunded: 0, selfPaid: 0, swapped: 0, unverified: 0, real: 0, pending: 0 },
    netInflow: 0,
    independentBuyers: 0,
    buyers,
    reputation: { agentIds: [], entries: [], ignored: 0, rawScore: null, weightedScore: null },
  }
  return { ...content, statementHash: keccak256(stringToBytes(canonicalJson(content))), generatedAt: '2026-12-06T00:00:00Z', auditorSignature: null }
}

export const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const

export function linkedBuyer(address: Address, seller: Address, amount: number): StatementBuyer {
  return {
    address,
    label: 'linked',
    rule: 1,
    linkType: 'self-paid',
    amount,
    jobs: [{ jobId: 7, state: 'Completed', amount, fundTx: tx(3) }],
    evidence: [
      { from: seller, to: '0x00000000000000000000000000000000000000e1', tx: tx(1) },
      { from: '0x00000000000000000000000000000000000000e1', to: address, tx: tx(2) },
    ],
  }
}
