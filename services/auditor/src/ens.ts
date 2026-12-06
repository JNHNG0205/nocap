/** ENS reads and audit-record writes for the auditor (TRD 7.2, 7.3), on top of E's helpers. */
import { createPublicClient, http, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { AUDIT_TEXT_KEYS, buildSetTextTx, type UnsignedTx } from "@nocap/shared/ens";
import type { Address, Statement } from "@nocap/shared";

export function ensClient(): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) }) as PublicClient;
}

/** The name goes into the statement only if it resolved to the seller at the audited block. */
export async function verifiedEnsName(client: PublicClient, name: string, seller: Address, block: number): Promise<string> {
  const normalized = normalize(name);
  const resolved = await client.getEnsAddress({ name: normalized, blockNumber: BigInt(block) });
  if (resolved?.toLowerCase() !== seller) throw new Error(`${normalized} resolves to ${resolved ?? "nothing"} at block ${block}, not ${seller}`);
  return normalized;
}

/** The three auditor-only records (TRD 7.2): independent buyers, real revenue, statement CID. */
export function auditRecords(s: Statement, cid: string): Record<string, string> {
  return {
    [AUDIT_TEXT_KEYS.realCustomers]: String(s.independentBuyers),
    [AUDIT_TEXT_KEYS.auditedProfit]: String(s.totals.real),
    [AUDIT_TEXT_KEYS.auditLink]: `ipfs://${cid}`,
  };
}

/** One tx setting all three records on the name's own resolver, where the auditor holds only these keys. */
export async function auditRecordsTx(client: PublicClient, s: Statement, cid: string): Promise<UnsignedTx> {
  if (!s.ensName) throw new Error("statement has no ensName; audit with --ens <name>");
  const resolver = await client.getEnsResolver({ name: s.ensName });
  if (/^0x0{40}$/i.test(resolver)) throw new Error(`${s.ensName} has no resolver`);
  return buildSetTextTx(resolver, s.ensName, auditRecords(s, cid));
}
