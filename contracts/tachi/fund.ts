/**
 * Turns signet BTC into spendable Tachi VTXOs for deploy.ts, following docs.tachibtc.com/vtxo-quickstart.
 * Uses only Tachi's public signet endpoint (its Bitcoin proxy allows every method this needs).
 *
 *   pnpm --filter @nocap/tachi-deploy fund:tachi
 *
 * Run it repeatedly; each run does the next step:
 *   1. No TACHI_MNEMONIC yet → creates one and appends it to contracts/.env (git-ignored).
 *   2. Wallet empty → prints a signet address to fund from any public signet faucet. Then re-run.
 *   3. Funded → creates the vault, deposits on Bitcoin L1, saves progress to .fund-state.json.
 *   4. Waits for confirmations, registers the deposit on Tachi, waits until the VTXO is committed.
 *
 * Env: FUND_SATS: how much to deposit. Default: the whole confirmed balance minus an L1 fee buffer.
 *      Deploys reserve ~3,500 sats in total and refund most of it, so MIN_DEPOSIT is enough.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BitcoinCoreRpcClient, WalletAggregator } from "@tachibtc/taurus-wallet-aggregator";
import {
  broadcastTachiTx,
  buildTachiTxDeposit,
  createVault,
  depositToVault,
  getAccountNonce,
  signTachiTx,
  verifyVaultP2tr,
  vtxoIdFromDeposit,
  waitForVtxoCommit,
} from "@tachibtc/taurus-vault-core";
import { evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";
import { NETWORK, TACHI_URL, tachiKey } from "./keys.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENV_FILE = join(HERE, "..", ".env");
const STATE_FILE = join(HERE, ".fund-state.json");
const FEE_RATE = 2; // sat/vB, as in Tachi's examples
const L1_FEE_BUFFER = 1_000n; // a 2 sat/vB deposit tx costs a few hundred sats
const MIN_DEPOSIT = 5_000n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. key ----------

const rpc = new BitcoinCoreRpcClient({ url: `${TACHI_URL}/` });
let mnemonic = process.env.TACHI_MNEMONIC;
if (!mnemonic) {
  mnemonic = WalletAggregator.createNew({ network: NETWORK, rpc }).mnemonic;
  appendFileSync(ENV_FILE, `\n# Tachi signet key (fund.ts / deploy.ts). Testnet only. Never reuse elsewhere.\nTACHI_MNEMONIC="${mnemonic}"\n`);
  console.log(`Created a new TACHI_MNEMONIC and appended it to ${ENV_FILE}.`);
}
const key = tachiKey(mnemonic);
console.log(`Tachi key (x-only) ${key.xOnlyHex}\nEVM address       ${evmAddressFromPubKey(key.xOnlyHex)}\n`);

/** Tachi's public bitcoind is shared and runs one scantxoutset at a time: wait for others' scans. */
async function syncWallet() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await wallet.sync();
    } catch (e) {
      if (!String(e).includes("Scan already in progress") || attempt >= 30) throw e;
      console.log(`node is busy with another scan, retrying in 20s (attempt ${attempt}) ...`);
      await sleep(20_000);
    }
  }
}

const wallet = WalletAggregator.fromMnemonic(mnemonic, { network: NETWORK, rpc }).addAccount({ addressType: "p2wpkh" });

type State = { txid: string; amountSats: string; vtxoId?: string };
let state: State | undefined = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : undefined;

if (state?.vtxoId) {
  console.log(`Already done: VTXO ${state.vtxoId} (${state.amountSats} sats). Delete ${STATE_FILE} to fund again.`);
  process.exit(0);
}

// ---------- 2 + 3. fund the wallet, deposit into the vault ----------

const vault = await createVault({ network: NETWORK, userWallet: wallet, validators: { endpoint: `${TACHI_URL}/tachi_validators` } });
verifyVaultP2tr(vault.p2tr);
if (vault.userKey.xOnly.toString("hex") !== key.xOnlyHex) {
  throw new Error(`vault commits to ${vault.userKey.xOnly.toString("hex")}, expected ${key.xOnlyHex}`);
}

if (!state) {
  await syncWallet();
  const { confirmed, unconfirmed } = wallet.balance;
  const amount = process.env.FUND_SATS ? BigInt(process.env.FUND_SATS) : confirmed - L1_FEE_BUFFER;
  if (amount < MIN_DEPOSIT || confirmed < amount + L1_FEE_BUFFER) {
    console.log(`Signet wallet: ${confirmed} confirmed, ${unconfirmed} unconfirmed sats. Need ${MIN_DEPOSIT + L1_FEE_BUFFER} confirmed.`);
    console.log(`Send signet BTC from a public Bitcoin signet faucet to:\n\n    ${wallet.receiveAddress}\n`);
    console.log("(The address changes once one has been used. Earlier addresses still count.)");
    console.log("Re-run once it has 1 confirmation (~10 minutes).");
    process.exit(0);
  }

  console.log(`Depositing ${amount} of ${confirmed} sats into vault ${vault.p2tr.address} ...`);
  const deposit = await depositToVault({
    vault,
    userWallet: wallet,
    rpc,
    amountSats: amount,
    feeRateSatVb: FEE_RATE,
    skipSync: true, // just synced; a second scan could collide with others again
  });
  state = { txid: deposit.txid, amountSats: amount.toString() };
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
  console.log(`L1 deposit tx ${deposit.txid} (saved to ${STATE_FILE})`);
}

// ---------- 4. register on Tachi once the L1 deposit confirms ----------

for (;;) {
  const tx = await rpc.call<{ confirmations?: number }>("getrawtransaction", [state.txid, true]);
  if ((tx.confirmations ?? 0) >= 1) break;
  console.log(`waiting for L1 confirmation of ${state.txid} ...`);
  await sleep(60_000);
}

const amountSats = BigInt(state.amountSats);
for (let attempt = 1; ; attempt++) {
  const pubKey = Buffer.from(key.signer.publicKey);
  const nonce = await getAccountNonce(pubKey, { baseUrl: TACHI_URL });
  const draft = buildTachiTxDeposit({ userXOnly: pubKey, amountSats, nonce, feeSats: 2n });
  const signed = await signTachiTx(draft, key.signer);
  try {
    await broadcastTachiTx(signed, { url: `${TACHI_URL}/tachi_txBroadcastSync`, treatDuplicateAsAccepted: true });
    const vtxoId = vtxoIdFromDeposit(signed, 0);
    await waitForVtxoCommit(vtxoId, { baseUrl: TACHI_URL, overallTimeoutMs: 120_000, pollIntervalMs: 2_000 });
    state.vtxoId = vtxoId.toString("hex");
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
    console.log(`\nVTXO ${state.vtxoId} committed (${amountSats} sats). Ready: pnpm deploy:tachi --dry-run, then deploy:tachi.`);
    break;
  } catch (e) {
    // Tachi only accepts the deposit once its validators see enough L1 confirmations (count not documented).
    if (attempt >= 30) throw e;
    console.log(`deposit not accepted yet (attempt ${attempt}): ${String(e).slice(0, 200)}. Retrying in 60s ...`);
    await sleep(60_000);
  }
}
