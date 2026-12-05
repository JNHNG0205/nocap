/**
 * The single Tachi key used by fund.ts and deploy.ts, derived from TACHI_MNEMONIC.
 *
 * It is the p2wpkh receive key at index 0: the key a vault commits to, the owner of the VTXOs
 * the deposit creates, and the signer of EVM deploys. One key means the VTXOs are spendable
 * by the deploys with no extra steps.
 */
import { Keystore, getNetwork } from "@tachibtc/taurus-wallet-aggregator";
import { bytesToHex } from "@tachibtc/tachi-sdk-ts";

export const NETWORK = "signet";
export const TACHI_URL = (process.env.TACHI_RPC_URL ?? "https://rpc-signet.tachibtc.com").replace(/\/$/, "");

export function requireMnemonic(): string {
  const m = process.env.TACHI_MNEMONIC;
  if (!m) throw new Error("missing TACHI_MNEMONIC in contracts/.env (run `pnpm fund:tachi` to create one)");
  return m;
}

/** Index 0 is the deployer/funder. Indexes 1 and 2 are the Tachi evaluators (fixed at deployment). */
export const EVALUATOR_INDEXES = [1, 2];

export function tachiKey(mnemonic: string, index = 0) {
  const signer = Keystore.fromMnemonic(mnemonic, "", getNetwork(NETWORK), "p2wpkh", 0).signerFor(false, index);
  if (!signer.privateKey) throw new Error("keystore returned no private key");
  return {
    signer, // BIP32 node: what taurus-vault-core signs with
    privateKey: Uint8Array.from(signer.privateKey),
    xOnlyHex: bytesToHex(Uint8Array.from(signer.publicKey.subarray(1))),
  };
}
