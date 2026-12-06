/**
 * audit <seller> [--chain 11155111] [--to-block N] [--ens name]   build and save a statement
 * rerun <statement.json>                                          recompute one and compare (TRD 6.8)
 * publish <statement.json>                                        sign, CID, write the ENS audit records
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";
import { createWalletClient, http, recoverMessageAddress, type Hex as VHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { canonicalJson, type Address, type Statement } from "@nocap/shared";
import { audit, finalize, hashJson } from "./audit.ts";
import { auditRecords, auditRecordsTx, ensClient, verifiedEnsName } from "./ens.ts";
import { Etherscan } from "./etherscan.ts";
import { indexChain, type Deployment } from "./indexer.ts";
import { Store } from "./store.ts";
import type { AuditConfig, HubList, SeedList } from "./types.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const HERE = fileURLToPath(new URL("../", import.meta.url));
const CONFIRMATIONS = 10;

const readJson = <T>(p: string) => JSON.parse(readFileSync(join(ROOT, p), "utf8")) as T;

/**
 * Our contracts from deployments/<chainId>.json. The ERC-8004 registries aren't ours (Sepolia uses the
 * official ones), so they come from the same file if listed there, else from A's demo record of them.
 */
function loadDeployment(chainId: number): Deployment {
  const d = readJson<Deployment>(`contracts/deployments/${chainId}.json`);
  if (d.identityRegistry && d.reputationRegistry) return d;
  if (!existsSync(join(ROOT, `contracts/deployments/${chainId}-demo.json`))) return d;
  const demo = readJson<{ identityRegistry?: string; reputationRegistry?: string }>(`contracts/deployments/${chainId}-demo.json`);
  return { ...d, identityRegistry: demo.identityRegistry, reputationRegistry: demo.reputationRegistry };
}

function auditorVersion() {
  const commit = execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim();
  const dirty = execSync("git status --porcelain -- services/auditor packages/shared", { cwd: ROOT }).toString().trim();
  return `git:${commit}${dirty ? "-dirty" : ""}`;
}

async function build(seller: Address, chainId: number, toBlock: number | null, ensName: string | null) {
  const apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey) throw new Error("ETHERSCAN_API_KEY is not set (services/auditor/.env)");
  const deployment = loadDeployment(chainId);
  const config = readJson<AuditConfig>("config/audit-config.json");
  const hubList = readJson<HubList>("config/hub-list.json");
  const seedList = readJson<SeedList>("config/seed-list.json");
  const es = new Etherscan(apiKey, chainId);
  const store = new Store(join(HERE, "auditor.sqlite"), chainId);

  const to = toBlock ?? (await es.blockNumber()) - CONFIRMATIONS;
  const hubs = new Set(hubList.hubs.map((h) => h.address.toLowerCase() as Address));
  const data = await indexChain(es, store, deployment, to, hubs, config.maxHops);
  if (ensName) data.ensNames[seller] = await verifiedEnsName(ensClient(), ensName, seller, to);
  const decimals = Number(await es.ethCall(deployment.MockUSDC, "0x313ce567", to)); // decimals()
  const content = audit({ seller, data, hubList, seedList, config, auditorVersion: auditorVersion(), decimals });
  return { content, store };
}

/** IPFS CIDv1 (raw, sha256) of the exact bytes to pin. Same scheme as encrypted deliveries. */
async function cidOf(bytes: Uint8Array) {
  return CID.createV1(raw.code, await sha256.digest(bytes)).toString();
}

const readStatement = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Statement;

function contentOf(s: Statement) {
  const { statementHash: _h, generatedAt: _g, auditorSignature: _s, ...content } = s;
  return content;
}

async function main() {
  const [cmd, arg, ...rest] = process.argv.slice(2);
  const flag = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };

  if (cmd === "audit" && arg) {
    const chainId = Number(flag("chain") ?? 11155111);
    const toBlock = flag("to-block") ? Number(flag("to-block")) : null;
    const { content, store } = await build(arg.toLowerCase() as Address, chainId, toBlock, flag("ens") ?? null);
    const statement = finalize(content, new Date().toISOString());
    store.putStatement(statement);
    const dir = join(HERE, "statements", String(chainId));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${statement.seller}-${statement.period.toBlock}.json`);
    writeFileSync(file, JSON.stringify(statement, null, 2) + "\n");
    console.log(JSON.stringify({ totals: statement.totals, independentBuyers: statement.independentBuyers, statementHash: statement.statementHash }, null, 2));
    console.log(`written ${file}`);
    return;
  }

  if (cmd === "rerun" && arg) {
    const published = readStatement(arg);
    const { content } = await build(published.seller, published.chainId, published.period.toBlock, published.ensName);
    const publishedContent = contentOf(published);
    const match = hashJson(content) === published.statementHash && hashJson(publishedContent) === published.statementHash;
    console.log(match ? `MATCH ${published.statementHash}` : `MISMATCH: published ${published.statementHash}, recomputed ${hashJson(content)}`);
    if (!match) {
      for (const k of ["auditorVersion", "hubListHash", "seedListHash", "config", "totals", "buyers", "reputation"] as const)
        if (canonicalJson(content[k]) !== canonicalJson(publishedContent[k])) console.log(`  differs: ${k}`);
      process.exitCode = 1;
    }
    if (published.auditorSignature)
      console.log(`signed by ${await recoverMessageAddress({ message: { raw: published.statementHash }, signature: published.auditorSignature as VHex })}`);
    return;
  }

  if (cmd === "publish" && arg) {
    const s = readStatement(arg);
    if (hashJson(contentOf(s)) !== s.statementHash) throw new Error("statementHash doesn't match the content; re-run the audit");

    // 1. Sign the hash (the signature sits outside the hashed content).
    const key = process.env.AUDITOR_PRIVATE_KEY as VHex | undefined;
    const auditor = key ? privateKeyToAccount(key) : null;
    if (auditor && !s.auditorSignature) {
      s.auditorSignature = await auditor.signMessage({ message: { raw: s.statementHash } });
      writeFileSync(arg, JSON.stringify(s, null, 2) + "\n");
    }

    // 2. The CID of the file as it will be pinned.
    const cid = await cidOf(readFileSync(arg));
    console.log(`statement ${s.statementHash}\nsignature ${s.auditorSignature ?? "none (AUDITOR_PRIVATE_KEY not set)"}\ncid ${cid}`);
    console.log("records", auditRecords(s, cid));

    // 3. The ENS audit records, sent by the auditor (simulated without a key).
    const client = ensClient();
    const tx = await auditRecordsTx(client, s, cid);
    const from = auditor?.address ?? (process.env.AUDITOR_ADDRESS as Address | undefined);
    if (!from) throw new Error("set AUDITOR_PRIVATE_KEY to send, or AUDITOR_ADDRESS to simulate");
    await client.call({ account: from, to: tx.to, data: tx.data });
    console.log(`simulated setText from ${from} on resolver ${tx.to}: ok`);
    if (!auditor) return;
    const wallet = createWalletClient({ account: auditor, chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data });
    await client.waitForTransactionReceipt({ hash });
    console.log(`ENS audit records written: https://sepolia.etherscan.io/tx/${hash}`);
    return;
  }

  console.error("usage: audit <seller> [--chain N] [--to-block N] [--ens name] | rerun <statement.json> | publish <statement.json>");
  process.exitCode = 2;
}

await main();
