// Pure helpers for showing and checking a revenue statement (TRD 6.6–6.8). No network here: the page and
// the tests both call these. Hashing follows the auditor exactly (services/auditor/src/audit.ts hashJson).
import { keccak256, recoverMessageAddress, sha256, stringToBytes, toHex, type Address, type Hex } from 'viem'
import { CID } from 'multiformats/cid'
import { canonicalJson, type Statement, type StatementBuyer, type StatementContent } from '@nocap/shared/statement'

export const hashJson = (v: unknown): Hex => keccak256(stringToBytes(canonicalJson(v)))

/** Everything that is hashed: the statement minus statementHash, generatedAt and auditorSignature (invariant 3). */
export function contentOf(s: Statement): StatementContent {
  const content: Partial<Statement> = { ...s }
  delete content.statementHash
  delete content.generatedAt
  delete content.auditorSignature
  return content as StatementContent
}

export type Verification = {
  recomputedHash: Hex
  hashMatches: boolean
  /** EIP-191 signer of the raw statementHash, as the auditor's `publish` signs it. */
  signer: Address | null
  signatureError?: string
}

export async function verifyStatement(s: Statement): Promise<Verification> {
  const recomputedHash = hashJson(contentOf(s))
  let signer: Address | null = null
  let signatureError: string | undefined
  if (s.auditorSignature) {
    try {
      signer = await recoverMessageAddress({ message: { raw: s.statementHash }, signature: s.auditorSignature })
    } catch (e) {
      signatureError = (e as Error).message.split('\n')[0]
    }
  }
  return { recomputedHash, hashMatches: recomputedHash === s.statementHash, signer, signatureError }
}

/** `audit-link` is `ipfs://<cid>` (services/auditor/src/ens.ts). Returns the normalised CID, or null if it isn't one. */
export function cidFromAuditLink(link: string | null): string | null {
  if (!link) return null
  try {
    return CID.parse(link.trim().replace(/^ipfs:\/\//, '')).toString()
  } catch {
    return null
  }
}

/**
 * Whether the bytes are what the CID names. The auditor pins CIDv1 raw sha2-256, so the gateway can't swap
 * the file. Other multihashes aren't checked (null).
 */
export function cidMatchesBytes(cid: string, bytes: Uint8Array): boolean | null {
  const mh = CID.parse(cid).multihash
  if (mh.code !== 0x12) return null
  return sha256(bytes) === toHex(mh.digest)
}

/** A loose shape check, so a non-statement file at the CID is reported instead of crashing the page. */
export function asStatement(v: unknown): Statement | null {
  const s = v as Statement
  if (!s || typeof s !== 'object') return null
  if (typeof s.statementHash !== 'string' || typeof s.seller !== 'string' || !s.totals || !Array.isArray(s.buyers) || !s.reputation) return null
  return s
}

export type LineKey = 'claimed' | 'refunded' | 'selfPaid' | 'swapped' | 'unverified' | 'pending' | 'real'
export type LineBuyer = { buyer: StatementBuyer; amount: number; note?: string }
export type Line = { key: LineKey; title: string; rule: string; amount: number; buyers: LineBuyer[]; unattributed?: { amount: number; note: string } }

const PENDING = new Set(['Funded', 'Submitted', 'UnderEvaluation'])
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
// Amounts are decimal dollars; summing them in floats can leave 1e-15 residues.
const round = (x: number) => Math.round(x * 1e6) / 1e6

/**
 * The statement lines of TRD 6.6, each with the buyers behind it. Every amount comes from the statement;
 * this only regroups it. The one derived figure is the part of `unverified` no buyer accounts for: the
 * net-inflow check moving real revenue to unverified (TRD 6.6), which the statement reports only as a total.
 */
export function statementLines(s: Statement): Line[] {
  const jobsSum = (b: StatementBuyer, pick: (state: string) => boolean) => round(sum(b.jobs.filter((j) => pick(j.state)).map((j) => j.amount)))
  const withAmount = (xs: LineBuyer[]) => xs.filter((x) => x.amount > 0)

  const claimed = withAmount(s.buyers.map((b) => ({ buyer: b, amount: jobsSum(b, () => true) })))
  const refunded = withAmount(s.buyers.map((b) => ({ buyer: b, amount: jobsSum(b, (st) => st === 'Rejected' || st === 'Refunded') })))
  const pending = withAmount(s.buyers.map((b) => ({ buyer: b, amount: jobsSum(b, (st) => PENDING.has(st)) })))
  const selfPaid = withAmount(s.buyers.filter((b) => b.linkType === 'self-paid').map((b) => ({ buyer: b, amount: b.amount })))
  const swapped = withAmount(s.buyers.filter((b) => b.linkType === 'swapped').map((b) => ({ buyer: b, amount: b.amount })))
  const unverified = withAmount([
    ...s.buyers.filter((b) => b.label === 'unknown').map((b) => ({ buyer: b, amount: b.amount })),
    ...s.buyers
      .filter((b) => b.label === 'independent' && b.counted !== undefined && b.amount > b.counted)
      .map((b) => ({ buyer: b, amount: round(b.amount - b.counted!), note: `over the per-buyer cap (${s.config.buyerCap})` })),
  ])
  const real = withAmount(s.buyers.filter((b) => b.label === 'independent').map((b) => ({ buyer: b, amount: b.counted ?? b.amount })))

  const ceilingCut = round(s.totals.unverified - sum(unverified.map((x) => x.amount)))
  return [
    { key: 'claimed', title: 'Claimed', rule: 'All funded escrow jobs', amount: s.totals.claimed, buyers: claimed },
    { key: 'refunded', title: 'Refunded', rule: 'Rejected and refunded jobs', amount: s.totals.refunded, buyers: refunded },
    { key: 'pending', title: 'Pending', rule: 'Funded, not yet settled', amount: s.totals.pending, buyers: pending },
    { key: 'selfPaid', title: 'Self-paid', rule: 'Completed jobs from linked buyers: a funding path from the seller group (TRD 6.5 rule 1)', amount: s.totals.selfPaid, buyers: selfPaid },
    { key: 'swapped', title: 'Swapped', rule: 'Completed jobs from linked buyers: a tight payment loop with the seller group (TRD 6.5 rule 2)', amount: s.totals.swapped, buyers: swapped },
    {
      key: 'unverified',
      title: 'Unverified',
      rule: 'Completed jobs from unknown buyers, plus anything over the per-buyer cap or the net-inflow ceiling',
      amount: s.totals.unverified,
      buyers: unverified,
      ...(ceilingCut > 0 ? { unattributed: { amount: ceilingCut, note: `moved from real by the net-inflow check: real revenue can't exceed net inflow into the seller group (${s.netInflow})` } } : {}),
    },
    { key: 'real', title: 'Real', rule: 'Completed jobs from independent buyers, after the per-buyer cap', amount: s.totals.real, buyers: real },
  ]
}

export type Hub = { address: string; type: string; name: string }
export type HubList = { version: number; hubs: Hub[] }

/** Hub types that are team-run demo stand-ins (TRD 6.3, 12.3): shown with a demo-actor label. */
export const DEMO_HUB_TYPES = new Set(['simulated-exchange', 'demo-gas-faucet'])

export const isTxHash = (v: unknown): v is Hex => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v)

/** The hub list to label with: only one whose hash is the statement's hubListHash (TRD 6.3). */
export function matchingHubList(s: Statement, candidate: HubList): HubList | null {
  return hashJson(candidate) === s.hubListHash ? candidate : null
}
