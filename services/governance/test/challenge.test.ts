// linkEvidence (PRD 6.7, TRD 9.5, invariant 4): only a "linked" buyer with a stored path can be challenged.
import { describe, expect, it } from 'vitest'
import type { Address } from 'viem'
import { linkEvidence } from '../src/challenge.js'
import { linkedBuyer, statementFor, tx } from './statement-fixture.js'

const SELLER: Address = '0x000000000000000000000000000000000000a001'
const LINKED: Address = '0x000000000000000000000000000000000000b001'
const UNKNOWN: Address = '0x000000000000000000000000000000000000b002'
const unknownBuyer = { ...linkedBuyer(UNKNOWN, SELLER, 3), label: 'unknown' as const, rule: 6 as const, linkType: undefined, evidence: [] }

describe('linkEvidence', () => {
  const s = statementFor(SELLER, [linkedBuyer(LINKED, SELLER, 5), unknownBuyer])

  it('returns the linked buyer path, amount and statement hash', () => {
    const doc = linkEvidence(s, LINKED.toUpperCase().replace('0X', '0x') as Address)
    expect(doc).toMatchObject({ seller: SELLER, buyer: LINKED, label: 'linked', amount: 5, statementHash: s.statementHash, chainId: 11155111 })
    expect(doc.evidence.map((h) => h.tx)).toEqual([tx(1), tx(2)])
  })

  it('refuses an "unknown" buyer', () => {
    expect(() => linkEvidence(s, UNKNOWN)).toThrow(/"unknown", not "linked"/)
  })

  it('refuses a buyer not in the statement', () => {
    expect(() => linkEvidence(s, '0x000000000000000000000000000000000000c001')).toThrow(/not in the statement/)
  })

  it('refuses "linked" with an empty path', () => {
    const empty = statementFor(SELLER, [{ ...linkedBuyer(LINKED, SELLER, 5), evidence: [] }])
    expect(() => linkEvidence(empty, LINKED)).toThrow(/no evidence path/)
  })

  it('refuses a malformed hop', () => {
    const bad = statementFor(SELLER, [{ ...linkedBuyer(LINKED, SELLER, 5), evidence: [{ from: SELLER, to: LINKED, tx: '0x1234' }] }])
    expect(() => linkEvidence(bad, LINKED)).toThrow(/malformed evidence hop/)
  })

  it('refuses an edited statement (hash mismatch)', () => {
    const edited = { ...s, buyers: [{ ...s.buyers[1], label: 'linked' as const, evidence: s.buyers[0].evidence }] }
    expect(() => linkEvidence(edited, UNKNOWN)).toThrow(/statementHash does not match/)
  })
})
