import { createPublicClient, http, keccak256, stringToBytes } from 'viem'
import { sepolia } from 'viem/chains'
import { AUDIT_TEXT_KEYS } from '@nocap/shared/ens/keys'
import { readTextRecords } from '@nocap/shared/ens/text'
import { canonicalJson, type Statement } from '@nocap/shared/statement'

const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) })
const gateway = (process.env.NOCAP_IPFS_GATEWAY ?? 'https://ipfs.io').replace(/\/+$/, '')

export type Loaded = {
  statement: Statement
  cid: string
  /** keccak256(canonicalJson(content)) recomputed here equals the statement's own statementHash. */
  hashOk: boolean
  /** The ENS name the CID came from, if any. */
  ensName: string | null
}

// `ref` is an ENS name (its `audit-link` is read live) or a bare CID (Tachi has no ENS: TRD 2.1).
export async function loadStatement(ref: string): Promise<Loaded> {
  let cid = ref
  let ensName: string | null = null
  if (ref.includes('.')) {
    ensName = ref
    const r = await readTextRecords(client, ref, [AUDIT_TEXT_KEYS.auditLink])
    const link = r[AUDIT_TEXT_KEYS.auditLink]
    if (!link) throw new Error(`${ref} has no audit-link record: no statement has been published`)
    cid = link.replace(/^ipfs:\/\//, '')
  }
  if (!/^[a-z0-9]+$/i.test(cid)) throw new Error('not a CID')
  const res = await fetch(`${gateway}/ipfs/${cid}`)
  if (!res.ok) throw new Error(`IPFS gateway returned ${res.status} for ${cid}`)
  const statement = (await res.json()) as Statement
  const content: Record<string, unknown> = { ...statement }
  for (const k of ['statementHash', 'generatedAt', 'auditorSignature']) delete content[k] // outside the hash (CLAUDE.md invariant 3)
  const hashOk = keccak256(stringToBytes(canonicalJson(content))) === statement.statementHash
  return { statement, cid, hashOk, ensName }
}
