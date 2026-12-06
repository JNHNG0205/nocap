// Challenger side of a slash (PRD 6.7, TRD 9.4–9.5): a linked buyer's evidence path from a published auditor
// statement (TRD 6.7) becomes a pinned evidence file, and its CID goes to SellerStake.submitLink.
import { erc20Abi, isAddress, isHex, keccak256, parseEventLogs, parseUnits, stringToBytes, type Address, type Hex } from 'viem'
import { canonicalJson, sellerStakeAbi, type Statement } from '@nocap/shared'
import type { Ipfs } from '@nocap/agent-tools'
import type { Clients } from './account.js'

const lower = (a: string) => a.toLowerCase()

/**
 * The evidence file for one buyer. Fails loudly unless the statement's hash matches its content and the
 * buyer is "linked" with a non-empty path of well-formed hops (invariant 4: never "unknown", never behaviour).
 */
export function linkEvidence(s: Statement, buyer: Address) {
  const { statementHash, generatedAt: _g, auditorSignature: _s, ...content } = s
  if (keccak256(stringToBytes(canonicalJson(content))) !== statementHash) throw new Error('statementHash does not match the statement content: not the published statement')
  const b = s.buyers.find((x) => lower(x.address) === lower(buyer))
  if (!b) throw new Error(`buyer ${buyer} is not in the statement for seller ${s.seller}`)
  if (b.label !== 'linked') throw new Error(`buyer ${buyer} is labelled "${b.label}", not "linked": no slash without a proven link`)
  if (!b.evidence.length) throw new Error(`buyer ${buyer} is "linked" but has no evidence path`)
  for (const h of b.evidence) {
    if (!isAddress(h.from) || !isAddress(h.to) || !isHex(h.tx) || h.tx.length !== 66) throw new Error(`malformed evidence hop ${JSON.stringify(h)}`)
  }
  if (!(b.amount > 0)) throw new Error(`buyer ${buyer} has no completed amount to call fake`)
  return {
    kind: 'nocap.link-evidence',
    version: 1,
    chainId: s.chainId,
    seller: s.seller,
    buyer: b.address,
    label: b.label,
    linkType: b.linkType ?? null,
    amount: b.amount,
    statementHash,
    evidence: b.evidence,
  }
}

/**
 * Pins the evidence file, approves the challenge bond if needed, and calls
 * `submitLink(seller, buyer, evidenceCid, fakeAmount)` as the challenger. fakeAmount is the buyer's completed
 * amount from the statement, in token units.
 */
export async function submitChallenge(
  c: Clients,
  challengerKey: Hex,
  sellerStake: Address,
  statement: Statement,
  buyer: Address,
  ipfs: Pick<Ipfs, 'add'>,
) {
  const doc = linkEvidence(statement, buyer)
  if (doc.chainId !== c.chain.id) throw new Error(`statement is for chain ${doc.chainId}, not ${c.chain.id}`)
  const w = c.wallet(challengerKey)
  const me = w.account!.address
  const read = <T>(functionName: string, args: unknown[] = [], address: Address = sellerStake, abi: any = sellerStakeAbi) =>
    c.public.readContract({ address, abi, functionName, args }) as Promise<T>
  if ((await read<bigint>('stakeOf', [doc.seller])) === 0n) throw new Error(`seller ${doc.seller} has no stake in ${sellerStake}`)
  const [token, bond] = await Promise.all([read<Address>('token'), read<bigint>('challengeBond')])
  const decimals = await read<number>('decimals', [], token, erc20Abi)
  const fakeAmount = parseUnits(String(doc.amount), decimals)
  if ((await read<bigint>('balanceOf', [me], token, erc20Abi)) < bond) throw new Error(`challenger ${me} needs ${bond} of token ${token} for the bond`)

  let approveTx: Hex | undefined
  if ((await read<bigint>('allowance', [me, sellerStake], token, erc20Abi)) < bond) {
    approveTx = await w.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [sellerStake, bond], account: w.account!, chain: c.chain })
    if ((await c.public.waitForTransactionReceipt({ hash: approveTx })).status !== 'success') throw new Error(`approve reverted: ${approveTx}`)
  }
  const evidenceCid = await ipfs.add(stringToBytes(canonicalJson(doc)))
  const { request } = await c.public.simulateContract({
    address: sellerStake,
    abi: sellerStakeAbi,
    functionName: 'submitLink',
    args: [doc.seller, doc.buyer, evidenceCid, fakeAmount],
    account: w.account!,
  })
  const hash = await w.writeContract(request as never)
  const r = await c.public.waitForTransactionReceipt({ hash })
  if (r.status !== 'success') throw new Error(`submitLink reverted: ${hash}`)
  const [ev] = parseEventLogs({ abi: sellerStakeAbi, eventName: 'LinkSubmitted', logs: r.logs })
  if (!ev) throw new Error('submitLink: no LinkSubmitted event')
  return { challengeId: ev.args.id, evidenceCid, fakeAmount, hash, approveTx, seller: doc.seller, buyer: doc.buyer }
}

/**
 * Before a slash request: the challenge must be open and still open when the time-lock ends (executeSlash
 * reverts `ChallengeIsExpired` after). Returns the TRD 9.5 amount, slashMultiple × fakeAmount; the contract
 * caps it at the remaining stake.
 */
export async function slashableAmount(c: Clients, sellerStake: Address, challengeId: bigint, timeLockSec: bigint): Promise<bigint> {
  const [ch, multiple, block] = await Promise.all([
    c.public.readContract({ address: sellerStake, abi: sellerStakeAbi, functionName: 'challenges', args: [challengeId] }),
    c.public.readContract({ address: sellerStake, abi: sellerStakeAbi, functionName: 'slashMultiple' }),
    c.public.getBlock(),
  ])
  const [, , , fakeAmount, , expiresAt, status] = ch
  if (status !== 1) throw new Error(`challenge ${challengeId} is not open (status ${status})`)
  if (BigInt(expiresAt) <= block.timestamp + timeLockSec) throw new Error(`challenge ${challengeId} expires at ${expiresAt}, before the ${timeLockSec}s time-lock ends`)
  return fakeAmount * BigInt(multiple)
}
