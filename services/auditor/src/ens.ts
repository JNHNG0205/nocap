/** ENS reads and audit-record writes for the auditor (TRD 7.2, 7.3), on top of E's helpers. */
import { BaseError, ContractFunctionRevertedError, createPublicClient, decodeAbiParameters, decodeFunctionResult, encodeFunctionData, hashTypedData, http, parseAbi, recoverAddress, type Hex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { namehash, normalize } from "viem/ens";
import { AUDIT_TEXT_KEYS, buildSetTextTx, dnsEncode, type UnsignedTx } from "@nocap/shared/ens";
import type { Address, Statement } from "@nocap/shared";

const ensip24Abi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);
/** ENSIP-10. ENSv2's PermissionedResolver answers reads only through this; a direct `data()` call reverts. */
const resolveAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes)"]);
const erc1271Abi = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);
const TWO_YEARS = 2 * 365 * 86_400;

/** What ENSIP-28 verification reads, all at one block. */
export interface OwnedAccountsReader {
  /** ENSIP-24 `data(node, key)` on the name's resolver; "0x" when unset. */
  data(key: string): Promise<Hex>;
  /** Whether the account has code (then ERC-1271 applies). */
  hasCode(account: Address): Promise<boolean>;
  /** ERC-1271 `isValidSignature` returned the magic value; false on revert. */
  isValid1271(account: Address, hash: Hex, signature: Hex): Promise<boolean>;
}

/**
 * ENSIP-28 owned accounts (TRD 6.2), verified as the spec's steps say (docs.ens.domains/ensip/28, draft,
 * read 2026-12-06). `now` is the audited block's timestamp, so a rerun at the same block agrees.
 * `recordsChainId` is the chain the name's records live on (the EIP-712 domain); `chainId` the accounts' chain.
 */
export async function declaredAccounts(
  r: OwnedAccountsReader,
  name: string,
  recordsChainId: number,
  chainId: number,
  now: number,
): Promise<Address[]> {
  const list = await r.data(`accounts[${chainId}]`);
  const words = (list.length - 2) / 64;
  if (!Number.isInteger(words)) return [];
  const listed = [...new Set(Array.from({ length: words }, (_, i) => `0x${list.slice(2 + i * 64 + 24, 2 + (i + 1) * 64)}`.toLowerCase() as Address))].sort();
  const verified: Address[] = [];
  for (const account of listed) {
    const proof = await r.data(`accounts[${chainId}][${account}]`);
    if (proof === "0x") continue;
    let expiresAt: bigint, signature: Hex;
    try {
      [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], proof);
    } catch {
      continue;
    }
    if (expiresAt === 0n || signature === "0x" || BigInt(now) >= expiresAt || expiresAt - BigInt(now) > BigInt(TWO_YEARS)) continue;
    const hash = hashTypedData({
      domain: { name: "ENS Name Owned Accounts", version: "1", chainId: recordsChainId },
      types: { Consent: [{ name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" }, { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" }] },
      primaryType: "Consent",
      message: { node: namehash(name), accountChainId: BigInt(chainId), account, expiresAt },
    });
    let ok: boolean;
    if (await r.hasCode(account)) ok = await r.isValid1271(account, hash, signature);
    else ok = await recoverAddress({ hash, signature }).then((a) => a.toLowerCase() === account && !/^0x0{40}$/.test(account), () => false);
    if (ok) verified.push(account);
  }
  return verified;
}

/** The reader for a name on Sepolia, every call pinned to `block`. */
export async function ensReader(client: PublicClient, name: string, block: number): Promise<OwnedAccountsReader> {
  const blockNumber = BigInt(block);
  const resolver = await client.getEnsResolver({ name, blockNumber });
  const node = namehash(name);
  return {
    data: async (key) => {
      const call = encodeFunctionData({ abi: ensip24Abi, functionName: "data", args: [node, key] });
      const result = await client.readContract({ address: resolver, abi: resolveAbi, functionName: "resolve", args: [dnsEncode(name), call], blockNumber });
      return decodeFunctionResult({ abi: ensip24Abi, functionName: "data", data: result });
    },
    hasCode: async (account) => ((await client.getCode({ address: account, blockNumber })) ?? "0x") !== "0x",
    isValid1271: (account, hash, signature) =>
      client.readContract({ address: account, abi: erc1271Abi, functionName: "isValidSignature", args: [hash, signature], blockNumber }).then(
        (v) => v === "0x1626ba7e",
        (e: BaseError) => {
          // A revert is a failed check (ENSIP-28); any other error (RPC, network) must stop the audit.
          if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError)) return false;
          throw e;
        },
      ),
  };
}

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
