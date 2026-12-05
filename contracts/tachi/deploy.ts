/**
 * Deploys NoCap's Tachi Signet contracts (TRD 2.1) through the Tachi SDK.
 * Foundry can't deploy there: Tachi has no Ethereum JSON-RPC and pays gas from VTXOs.
 *
 *   pnpm --filter @nocap/tachi-deploy deploy:tachi --dry-run   simulate every deploy, no key needed
 *   pnpm --filter @nocap/tachi-deploy deploy:tachi             deploy for real (run fund:tachi first)
 *
 * Run `forge build` in contracts/ first. Reads artifacts from contracts/out/.
 *
 * Env:
 *   TACHI_RPC_URL      default https://rpc-signet.tachibtc.com
 *   TACHI_MNEMONIC     created and funded by fund.ts (see keys.ts)
 *   EVALUATORS         comma-separated evaluator addresses. Default: keys 1 and 2 of TACHI_MNEMONIC (keys.ts)
 *   GOVERNANCE         default 0x0…0: nobody can change the evaluator list, i.e. fixed at deployment
 *   CONFIRM_WINDOW, EVAL_WINDOW, TAKEOVER_WINDOW   seconds, default 600
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  TachiClient,
  EVM_CHAIN_ID,
  MAX_GAS_PER_EVM_CALL,
  buildDeployTx,
  contractAddress,
  evmAddressFromPubKey,
  evmTxHash,
  maxGasFeeSats,
  signEVMTx,
} from "@tachibtc/tachi-sdk-ts";
import { EVALUATOR_INDEXES, TACHI_URL, requireMnemonic, tachiKey } from "./keys.ts";
import { encodeDeployData, getAddress, zeroAddress, type Abi, type Address, type Hex } from "viem";

const CONTRACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");
const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`missing env ${name}`);
  return v;
};

const client = new TachiClient({ baseUrl: TACHI_URL });

function artifact(name: string, file = `${name}.sol`): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(readFileSync(join(CONTRACTS_DIR, "out", file, `${name}.json`), "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

function initCode(name: string, args: unknown[]): Hex {
  const { abi, bytecode } = artifact(name);
  return encodeDeployData({ abi, bytecode, args });
}

// ---------- signer ----------

const key = dryRun ? undefined : tachiKey(requireMnemonic());
const privateKey = key?.privateKey;
const pubKey = key?.xOnlyHex;
const sender = pubKey ? (getAddress(evmAddressFromPubKey(pubKey)) as Address) : zeroAddress;
let nonce = pubKey ? await client.getEvmNonce(pubKey) : 0n;

/** Address the next deploy gets. In a key-less dry run a placeholder: constructors only store it. */
const nextAddress = (): Address =>
  getAddress(pubKey ? contractAddress(sender, nonce) : `0x${(nonce + 1n).toString(16).padStart(40, "0")}`) as Address;

// ---------- deploy one contract ----------

async function deploy(name: string, code: Hex): Promise<Address> {
  const sim = await client.evmCall({ from: sender, data: code });
  if (sim.status !== 1) throw new Error(`${name}: simulated deploy failed: ${sim.error}`);
  const gasLimit = BigInt(Math.min(Math.ceil(sim.gas_used * 1.2), Number(MAX_GAS_PER_EVM_CALL)));
  console.log(`${name.padEnd(24)} simulated ${sim.gas_used.toLocaleString()} gas (cap 1,000,000), limit ${gasLimit}`);
  if (dryRun || !pubKey || !privateKey) {
    const simulated = nextAddress();
    nonce += 1n;
    return simulated;
  }

  const fee = maxGasFeeSats({ gasLimit, gasPrice: 1n });
  const { vtxos } = await client.getAddressVtxos(pubKey);
  const input = vtxos.filter((v) => !v.locked && !v.spent).sort((a, b) => b.amount - a.amount)[0];
  if (!input || BigInt(input.amount) < fee) {
    throw new Error(`${name}: need an unlocked VTXO with at least ${fee} sats (largest: ${input?.amount ?? 0})`);
  }

  const change = BigInt(input.amount) - fee;
  const tx = buildDeployTx({
    inputs: [input.id],
    outputs: change > 0n ? [{ owner: pubKey, amount: change }] : [],
    pubKey,
    nonce,
    gasLimit,
    gasPrice: 1n,
    initCode: code,
  });
  const signed = await signEVMTx(tx, (sigHash) => schnorr.sign(sigHash, privateKey));
  const hash = await evmTxHash(signed);
  const sent = await client.sendEvmTx(signed);
  if ((sent as { code?: number }).code) throw new Error(`${name}: broadcast rejected: ${JSON.stringify(sent)}`);

  const receipt = await waitForReceipt(hash);
  if (receipt.status !== 1) throw new Error(`${name}: deploy failed on-chain (${hash}): ${receipt.error}`);
  nonce += 1n;
  console.log(`${"".padEnd(24)} deployed at ${receipt.contract_address} (tx ${hash})`);
  return getAddress(receipt.contract_address!) as Address;
}

async function waitForReceipt(hash: string) {
  for (let i = 0; i < 60; i++) {
    try {
      return await client.getEvmReceipt(hash);
    } catch (e) {
      if (!String(e).includes("no evm receipt")) throw e;
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  throw new Error(`no receipt for ${hash} after 5 minutes`);
}

// ---------- the deployment ----------

const defaultEvaluators = () =>
  EVALUATOR_INDEXES.map((i) => evmAddressFromPubKey(tachiKey(requireMnemonic(), i).xOnlyHex)).join(",");
const evaluators = (process.env.EVALUATORS || (dryRun ? "0x00000000000000000000000000000000000000E1" : defaultEvaluators()))
  .split(",")
  .map((a) => getAddress(a.trim()));
const governance = getAddress(env("GOVERNANCE", zeroAddress));
const windows = ["CONFIRM_WINDOW", "EVAL_WINDOW", "TAKEOVER_WINDOW"].map((k) => BigInt(env(k, "600")));

const { latest_block_height: startHeight } = await client.getNodeInfo();
console.log(`${dryRun ? "DRY RUN" : "DEPLOY"} as ${sender}, nonce ${nonce}, height ${startHeight}\n`);

const usdc = await deploy("MockUSDC", initCode("MockUSDC", []));
const registry = await deploy("EvaluatorRegistry", initCode("EvaluatorRegistry", [governance, evaluators]));
const escrow = await deploy("Escrow", initCode("Escrow", [usdc, registry, ...windows]));
const identity = await deploy("IdentityRegistryLite", initCode("IdentityRegistryLite", []));
const reputation = await deploy("ReputationRegistryLite", initCode("ReputationRegistryLite", [identity]));

if (!dryRun) {
  const out = join(CONTRACTS_DIR, "deployments", `${EVM_CHAIN_ID}.json`);
  const deployment = {
    chainId: Number(EVM_CHAIN_ID),
    network: "tachi-signet",
    startHeight,
    governance,
    evaluators,
    MockUSDC: usdc,
    EvaluatorRegistry: registry,
    Escrow: escrow,
    IdentityRegistry: identity,
    ReputationRegistry: reputation,
  };
  writeFileSync(out, JSON.stringify(deployment, null, 2) + "\n");
  console.log(`\nwrote ${out}`);
}
