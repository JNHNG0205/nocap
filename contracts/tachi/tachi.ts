/**
 * Minimal Tachi EVM helpers shared by deploy.ts and demo.ts.
 * Tachi has no Ethereum JSON-RPC: transactions go through @tachibtc/tachi-sdk-ts and pay gas from VTXOs.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  TachiClient,
  MAX_GAS_PER_EVM_CALL,
  buildCallTx,
  buildDeployTx,
  evmAddressFromPubKey,
  evmTxHash,
  maxGasFeeSats,
  signEVMTx,
  type EVMReceipt,
  type EVMTxOutput,
} from "@tachibtc/tachi-sdk-ts";
import { getAddress, type Abi, type Address, type Hex } from "viem";
import { TACHI_URL } from "./keys.ts";

export const CONTRACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const EXPLORER = "https://signet.tachibtcscan.com";
export const client = new TachiClient({ baseUrl: TACHI_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIN_OUTPUT_SATS = 330n; // Tachi rejects smaller outputs

export function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(readFileSync(join(CONTRACTS_DIR, "out", `${name}.sol`, `${name}.json`), "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

/** A Tachi key that can send EVM transactions. */
export interface Actor {
  name: string;
  privateKey: Uint8Array;
  xOnlyHex: string;
  address: Address;
}

export function actor(name: string, key: { privateKey: Uint8Array; xOnlyHex: string }): Actor {
  return { name, ...key, address: getAddress(evmAddressFromPubKey(key.xOnlyHex)) as Address };
}

export async function simulate(from: Address, data: Hex, to?: Address) {
  const sim = await client.evmCall({ from, to, data });
  if (sim.status !== 1) throw new Error(`simulation failed: ${sim.error ?? ""} ${sim.return_data ?? ""}`);
  return sim;
}

/** Largest spendable VTXO. Change from the previous tx can take a moment to appear. */
async function pickInput(a: Actor, needed: bigint) {
  for (let i = 0; i < 20; i++) {
    const { vtxos } = await client.getAddressVtxos(a.xOnlyHex);
    const best = vtxos.filter((v) => !v.locked && !v.spent).sort((x, y) => y.amount - x.amount)[0];
    if (best && BigInt(best.amount) >= needed) return best;
    await sleep(3_000);
  }
  throw new Error(`${a.name} has no unlocked VTXO with ${needed} sats`);
}

export interface Sent {
  hash: string;
  receipt: EVMReceipt;
  gasUsed: number;
}

/**
 * Simulate, then send one deploy (no `to`) or call, paying gas from `a`'s VTXOs.
 * `pay` creates extra VTXOs for other keys (used to fund the demo actors). Waits for the receipt.
 */
export async function send(a: Actor, data: Hex, to?: Address, pay: EVMTxOutput[] = []): Promise<Sent> {
  const sim = await simulate(a.address, data, to);
  const gasLimit = BigInt(Math.min(Math.ceil(sim.gas_used * 1.2), Number(MAX_GAS_PER_EVM_CALL)));
  const fee = maxGasFeeSats({ gasLimit, gasPrice: 1n });
  const paid = pay.reduce((s, o) => s + o.amount, 0n);
  const input = await pickInput(a, fee + paid);
  const change = BigInt(input.amount) - fee - paid;
  const outputs = [...pay, ...(change >= MIN_OUTPUT_SATS ? [{ owner: a.xOnlyHex, amount: change }] : [])];

  const common = { inputs: [input.id], outputs, pubKey: a.xOnlyHex, nonce: await client.getEvmNonce(a.xOnlyHex), gasLimit, gasPrice: 1n };
  const tx = to ? buildCallTx({ ...common, to, data }) : buildDeployTx({ ...common, initCode: data });
  const signed = await signEVMTx(tx, (sigHash) => schnorr.sign(sigHash, a.privateKey));
  const hash = await evmTxHash(signed);
  const sent = await client.sendEvmTx(signed);
  if ((sent as { code?: number }).code) throw new Error(`${a.name}: broadcast rejected: ${JSON.stringify(sent)}`);

  const receipt = await waitForReceipt(hash);
  if (receipt.status !== 1) throw new Error(`${a.name}: tx ${hash} failed on-chain: ${receipt.error}`);
  return { hash, receipt, gasUsed: receipt.gas_used };
}

async function waitForReceipt(hash: string): Promise<EVMReceipt> {
  for (let i = 0; i < 100; i++) {
    try {
      return await client.getEvmReceipt(hash);
    } catch (e) {
      if (!String(e).includes("no evm receipt")) throw e;
      await sleep(3_000);
    }
  }
  throw new Error(`no receipt for ${hash} after 5 minutes`);
}

/** Read-only call; returns the raw return data. */
export async function read(to: Address, data: Hex): Promise<Hex> {
  return (await simulate("0x0000000000000000000000000000000000000000", data, to)).return_data as Hex;
}

/** eth_getLogs equivalent (SDK 0.3.0 lacks it). Pages through the daemon's 2,000-block window. */
export async function getLogs(filter: { fromHeight: number; address: Address; topic0?: Hex; topic2?: Hex }) {
  const { latest_block_height: head } = await client.getNodeInfo();
  const logs: { topics: Hex[]; data: Hex; tx_hash: string; height: number }[] = [];
  for (let from = filter.fromHeight; from <= head; ) {
    const q = new URLSearchParams({ from_height: String(from), to_height: String(Math.min(from + 1999, head)), address: filter.address });
    if (filter.topic0) q.set("topic0", filter.topic0);
    if (filter.topic2) q.set("topic2", filter.topic2);
    const res = await fetch(`${TACHI_URL}/tachi_evmLogs?${q}`);
    if (!res.ok) throw new Error(`tachi_evmLogs ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { logs: typeof logs; scanned_to: number };
    logs.push(...body.logs);
    from = body.scanned_to + 1;
  }
  return logs;
}
