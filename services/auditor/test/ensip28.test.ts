/** ENSIP-28 owned accounts (TRD 6.2): only accounts with a valid, unexpired consent join the seller group. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { concat, decodeFunctionData, encodeAbiParameters, pad, parseAbi, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { namehash } from "viem/ens";
import type { Address } from "@nocap/shared";
import { dnsEncode } from "@nocap/shared/ens";
import { declaredAccounts, ensReader, type OwnedAccountsReader } from "../src/ens.ts";

const NAME = "weatherbot.nocap.eth";
const CHAIN = 11155111;
const NOW = 1_780_000_000;
const DAY = 86_400;
const keys = ["0x" + "11".repeat(32), "0x" + "22".repeat(32), "0x" + "33".repeat(32)] as Hex[];
const [a, b, c] = keys.map((k) => privateKeyToAccount(k));
const lc = (x: string) => x.toLowerCase() as Address;

const consent = (signer: typeof a, account: Address, expiresAt: bigint, name = NAME) =>
  signer.signTypedData({
    domain: { name: "ENS Name Owned Accounts", version: "1", chainId: CHAIN },
    types: { Consent: [{ name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" }, { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" }] },
    primaryType: "Consent",
    message: { node: namehash(name), accountChainId: BigInt(CHAIN), account, expiresAt },
  });

function reader(records: Record<string, Hex>, contracts: Record<Address, boolean> = {}): OwnedAccountsReader {
  return {
    data: async (key) => records[key] ?? "0x",
    hasCode: async (acct) => acct in contracts,
    isValid1271: async (acct) => contracts[acct],
  };
}
const list = (...accts: Address[]) => concat(accts.map((x) => pad(x)));
const proof = (expiresAt: bigint, sig: Hex) => encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, sig]);
const key = (x: Address) => `accounts[${CHAIN}][${lc(x)}]`;

test("ENSIP-28: valid consent verifies; expired, too-far, wrong-signer and missing proofs don't", async () => {
  const exp = BigInt(NOW + 30 * DAY);
  const records: Record<string, Hex> = {
    [`accounts[${CHAIN}]`]: list(a.address, b.address, c.address),
    [key(a.address)]: proof(exp, await consent(a, a.address, exp)),
    [key(b.address)]: proof(exp, await consent(c, b.address, exp)), // signed by someone else
  };
  assert.deepEqual(await declaredAccounts(reader(records), NAME, CHAIN, CHAIN, NOW), [lc(a.address)]);

  const expired = BigInt(NOW);
  records[key(a.address)] = proof(expired, await consent(a, a.address, expired));
  assert.deepEqual(await declaredAccounts(reader(records), NAME, CHAIN, CHAIN, NOW), []);

  const tooFar = BigInt(NOW + 2 * 365 * DAY + 1);
  records[key(a.address)] = proof(tooFar, await consent(a, a.address, tooFar));
  assert.deepEqual(await declaredAccounts(reader(records), NAME, CHAIN, CHAIN, NOW), []);

  // A consent for another name doesn't carry over.
  records[key(a.address)] = proof(exp, await consent(a, a.address, exp, "newsbot.nocap.eth"));
  assert.deepEqual(await declaredAccounts(reader(records), NAME, CHAIN, CHAIN, NOW), []);
});

test("ENSIP-28: contract accounts verify through ERC-1271 only", async () => {
  const exp = BigInt(NOW + DAY);
  const safe = "0x00000000000000000000000000000000000000aa" as Address;
  const bad = "0x00000000000000000000000000000000000000bb" as Address;
  const records: Record<string, Hex> = {
    [`accounts[${CHAIN}]`]: list(safe, bad),
    [key(safe)]: proof(exp, "0x01"),
    [key(bad)]: proof(exp, "0x01"),
  };
  assert.deepEqual(await declaredAccounts(reader(records, { [safe]: true, [bad]: false }), NAME, CHAIN, CHAIN, NOW), [safe]);
});

test("ENSIP-28: no list or a malformed list declares nothing", async () => {
  assert.deepEqual(await declaredAccounts(reader({}), NAME, CHAIN, CHAIN, NOW), []);
  assert.deepEqual(await declaredAccounts(reader({ [`accounts[${CHAIN}]`]: "0x1234" }), NAME, CHAIN, CHAIN, NOW), []);
});

test("ENSv2: data records are read through resolve(name, call) at the audited block, never data() directly", async () => {
  const record = "0xabcd";
  const client = {
    getEnsResolver: async () => "0x00000000000000000000000000000000000000cc",
    readContract: async (c: { functionName: string; args: [Hex, Hex]; blockNumber: bigint }) => {
      assert.equal(c.functionName, "resolve"); // PermissionedResolver reverts on a direct data() call
      assert.equal(c.blockNumber, 123n);
      assert.equal(c.args[0], dnsEncode(NAME));
      const inner = decodeFunctionData({ abi: parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]), data: c.args[1] });
      assert.deepEqual(inner.args, [namehash(NAME), "accounts[11155111]"]);
      return encodeAbiParameters([{ type: "bytes" }], [record]);
    },
  } as unknown as PublicClient;
  assert.equal(await (await ensReader(client, NAME, 123)).data("accounts[11155111]"), record);
});
