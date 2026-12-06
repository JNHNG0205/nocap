/**
 * Tachi Signet end-to-end demo (PRD 9.2, TRD 12.2) against the deployed contracts:
 *   register two agents → discover one by capability → hire twice → encrypted delivery →
 *   evaluator approves one job and rejects the other → feedback recorded for both.
 *
 *   pnpm --filter @nocap/tachi-deploy demo:tachi
 *
 * All actors except the evaluators are team-run test agents, derived from TACHI_MNEMONIC (keys.ts): 0 deployer/funder,
 * 3 buyer, 4 WeatherBot, 5 NewsBot. The evaluators are role C's evaluator service (services/evaluator): its two keys
 * are the registry's fixed list, so this script never signs a verdict. It funds their gas, posts each reveal to
 * EVALUATOR_URL/reveal and waits for the service's on-chain complete/reject (TRD 4.2, 5).
 * Re-runnable: agents already registered are reused; each run hires two new jobs.
 * Ciphertexts are pinned to IPFS via Pinata so the evaluator can check availability, and kept in demo-out/.
 * Env: TACHI_SERVICE_EVALUATORS (the service keys' x-only public keys, comma-separated), EVALUATOR_URL,
 * PINATA_JWT_SECRET, PINATA_GATEWAY_URL.
 *
 * Writes every transaction with explorer links to deployments/1413695561-demo.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { x25519 } from "@noble/curves/ed25519.js";
import { makeDelivery, specHashOf } from "./delivery.ts";
import { createIpfsClient } from "@nocap/shared";
import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";
import {
  bytesToHex as toHex,
  concat,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  keccak256,
  pad,
  toBytes,
  toEventSelector,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { EVM_CHAIN_ID, evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";
import { requireMnemonic, tachiKey } from "./keys.ts";
import { CONTRACTS_DIR, EXPLORER, actor, artifact, client, getLogs, read, send, type Actor, type Sent } from "./tachi.ts";

const D = JSON.parse(readFileSync(join(CONTRACTS_DIR, "deployments", `${EVM_CHAIN_ID}.json`), "utf8"));
const OUT = join(CONTRACTS_DIR, "tachi", "demo-out");
mkdirSync(OUT, { recursive: true });

const abi = {
  usdc: artifact("MockUSDC").abi,
  escrow: artifact("Escrow").abi,
  identity: artifact("IdentityRegistryLite").abi,
  reputation: artifact("ReputationRegistryLite").abi,
};

const m = requireMnemonic();
const deployer = actor("deployer", tachiKey(m, 0));
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k} (see the header of demo.ts)`);
  return v;
};
// Role C's evaluator service keys, public halves only: this script funds their gas and never signs for them.
const evaluators = need("TACHI_SERVICE_EVALUATORS").split(",").map((x, i) => ({
  name: `evaluator-service-${i + 1}`, xOnlyHex: x.trim(), address: getAddress(evmAddressFromPubKey(x.trim())) as Address,
}));
const EVALUATOR_URL = need("EVALUATOR_URL").replace(/\/$/, "");
const ipfs = createIpfsClient({ pinataJwt: need("PINATA_JWT_SECRET"), gatewayUrl: need("PINATA_GATEWAY_URL") });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const buyer = actor("buyer", tachiKey(m, 3));
const weatherBot = actor("WeatherBot", tachiKey(m, 4));
const newsBot = actor("NewsBot", tachiKey(m, 5));

// ---------- bookkeeping ----------

const steps: { step: string; actor: string; tx: string; explorer: string; gasUsed: number }[] = [];
async function step(label: string, a: Actor, call: { abi: Abi; to: Address; fn: string; args: unknown[] }, pay = []) {
  const data = encodeFunctionData({ abi: call.abi, functionName: call.fn, args: call.args });
  const sent: Sent = await send(a, data, call.to, pay);
  steps.push({ step: label, actor: `${a.name} ${a.address}`, tx: sent.hash, explorer: `${EXPLORER}/tx/${sent.hash}`, gasUsed: sent.gasUsed });
  console.log(`✓ ${label.padEnd(52)} ${a.name.padEnd(10)} tx ${sent.hash.slice(0, 16)}…`);
  return sent;
}
async function view<T>(contractAbi: Abi, to: Address, fn: string, args: unknown[] = []): Promise<T> {
  const ret = await read(to, encodeFunctionData({ abi: contractAbi, functionName: fn, args }));
  return decodeFunctionResult({ abi: contractAbi, functionName: fn, data: ret }) as T;
}
const eventsOf = (s: Sent, contractAbi: Abi) =>
  s.receipt.logs.flatMap((l) => {
    try {
      return [decodeEventLog({ abi: contractAbi, data: l.data as Hex, topics: l.topics as [Hex, ...Hex[]] })];
    } catch {
      return [];
    }
  });

// ---------- 0. fund the actors' gas, mint test USDC to the buyer ----------

const SATS_PER_ACTOR = 3_000n;
const pay = [];
for (const a of [...evaluators, buyer, weatherBot, newsBot]) {
  const { vtxos } = await client.getAddressVtxos(a.xOnlyHex);
  const spendable = vtxos.filter((v) => !v.locked && !v.spent).reduce((s, v) => s + v.amount, 0);
  if (spendable < 2_000) pay.push({ owner: a.xOnlyHex, amount: SATS_PER_ACTOR });
}
await step(`fund ${pay.length} actors' gas, mint 100 mUSDC to buyer`, deployer, { abi: abi.usdc, to: D.MockUSDC, fn: "mint", args: [buyer.address, 100_000_000n] }, pay as never);

// ---------- 1. register two agents (ERC-8004 identity + capability metadata) ----------

const weatherContext = JSON.stringify({
  capabilities: ["weather", "forecast"],
  outputSchema: { type: "object", required: ["location", "date", "tempC"], properties: { location: { type: "string" }, date: { type: "string" }, tempC: { type: "number" } } },
});
const newsContext = JSON.stringify({ capabilities: ["news", "headlines"], outputSchema: { type: "object", required: ["headline"] } });
const meta = (ctx: string) => [
  { metadataKey: "capabilities", metadataValue: toHex(toBytes(JSON.parse(ctx).capabilities.join(","))) },
  { metadataKey: "agent-context", metadataValue: toHex(toBytes(ctx)) },
  { metadataKey: "test-actor", metadataValue: toHex(toBytes("team-run demo agent")) },
];
const registered = abi.identity.find((x) => x.type === "event" && x.name === "Registered")!;
for (const [a, uri, ctx] of [[weatherBot, "nocap://weatherbot", weatherContext], [newsBot, "nocap://newsbot", newsContext]] as const) {
  const existing = await getLogs({ fromHeight: D.startHeight, address: D.IdentityRegistry, topic0: toEventSelector(registered as never), topic2: pad(a.address) });
  if (existing.length) console.log(`  ${a.name} already registered (agent #${BigInt(existing[0].topics[1])}), reusing it`);
  else await step(`register ${a.name} (capabilities: ${JSON.parse(ctx).capabilities.join(",")})`, a, { abi: abi.identity, to: D.IdentityRegistry, fn: "register", args: [uri, meta(ctx)] });
}

// ---------- 2. buyer discovers a seller by capability, from on-chain logs ----------

const metadataSet = abi.identity.find((x) => x.type === "event" && x.name === "MetadataSet")!;
const logs = await getLogs({ fromHeight: D.startHeight, address: D.IdentityRegistry, topic0: toEventSelector(metadataSet as never), topic2: keccak256(toBytes("capabilities")) });
const matches = logs
  .map((l) => decodeEventLog({ abi: abi.identity, data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args as unknown as { agentId: bigint; metadataValue: Hex })
  .filter((a) => new TextDecoder().decode(toBytes(a.metadataValue)).split(",").includes("weather"));
const agentId = matches.at(-1)!.agentId;
const seller = getAddress(await view<Address>(abi.identity, D.IdentityRegistry, "ownerOf", [agentId]));
const agentContext = new TextDecoder().decode(toBytes(await view<Hex>(abi.identity, D.IdentityRegistry, "getMetadata", [agentId, "agent-context"])));
console.log(`  discovered agent #${agentId} with capability "weather" → ${seller} (${matches.length} weather agents on-chain)`);
if (seller !== weatherBot.address) throw new Error("discovery returned an unexpected seller");

// ---------- 3. hire twice through the escrow ----------

const buyerEncPriv = x25519.utils.randomSecretKey();
const buyerEncPub = x25519.getPublicKey(buyerEncPriv);
const { latest_block_time: now } = await client.getNodeInfo();
const requests = ["Forecast for Singapore on 2026-12-06", "Forecast for London on 2026-12-06"];

await step("buyer approves escrow for 2 mUSDC", buyer, { abi: abi.usdc, to: D.MockUSDC, fn: "approve", args: [D.Escrow, 2_000_000n] });
const jobs: { id: bigint; request: string; specHash: Hex; evaluator: Address }[] = [];
for (const request of requests) {
  const specHash = specHashOf(request, agentContext);
  const s = await step(`hire WeatherBot: "${request}" ($1)`, buyer, {
    abi: abi.escrow, to: D.Escrow, fn: "fund", args: [seller, 1_000_000n, BigInt(now + 3600), specHash, toHex(buyerEncPub)],
  });
  const funded = eventsOf(s, abi.escrow).find((e) => e.eventName === "JobFunded")!.args as unknown as { jobId: bigint; evaluator: Address };
  console.log(`  job #${funded.jobId}, evaluator ${funded.evaluator}`);
  jobs.push({ id: funded.jobId, request, specHash, evaluator: getAddress(funded.evaluator) });
}

// ---------- 4. seller delivers, encrypted to the buyer's key ----------
// Job A answers in the declared format. Job B is PRD scenario 8: the data source is down and the
// delivery doesn't match the output schema.

const deliveries = [
  { location: "Singapore", date: "2026-12-06", tempC: 31 },
  { error: "upstream weather API unavailable" },
];
const reveals: (Awaited<ReturnType<typeof makeDelivery>>)[] = [];
for (const [i, job] of jobs.entries()) {
  const d = await makeDelivery(deliveries[i], buyerEncPub, { chainId: BigInt(EVM_CHAIN_ID), escrow: D.Escrow, jobId: job.id });
  writeFileSync(join(OUT, `${d.cid}.bin`), d.ciphertext);
  const pinned = await ipfs.putRaw(d.ciphertext);
  if (pinned !== d.cid) throw new Error(`IPFS returned ${pinned}, expected ${d.cid}`);
  reveals.push(d);
  await step(`WeatherBot delivers job #${job.id} (encrypted, ${d.cid.slice(0, 12)}…)`, weatherBot, { abi: abi.escrow, to: D.Escrow, fn: "submit", args: [job.id, d.cid, d.ciphertextHash] });
}

// ---------- 5. buyer doesn't confirm; seller asks for evaluation ----------

for (const job of jobs) {
  await step(`WeatherBot requests evaluation of job #${job.id}`, weatherBot, { abi: abi.escrow, to: D.Escrow, fn: "requestEvaluation", args: [job.id] });
}

// ---------- 6. role C's evaluator service judges (TRD 4.2, 5): we hand it the reveal, it calls complete/reject ----------

const verdictFrom = Number((await client.getNodeInfo()).latest_block_height);
for (const [i, job] of jobs.entries()) {
  const d = reveals[i];
  const body = JSON.stringify({
    chainId: String(EVM_CHAIN_ID), escrow: D.Escrow, jobId: String(job.id), request: job.request, agentContext,
    deliverable: d.reveal.plaintext, ephPriv: toHex(d.reveal.ephPriv), nonce: toHex(d.reveal.nonce),
  });
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${EVALUATOR_URL}/reveal`, { method: "POST", headers: { "content-type": "application/json" }, body });
    if (res.status === 202 || res.status === 200) break;
    // 409: the service's watcher hasn't seen requestEvaluation yet (tech doc §8.6), so retry.
    if (res.status === 409 && attempt < 60) { await sleep(5_000); continue; }
    throw new Error(`evaluator /reveal for job #${job.id}: ${res.status} ${await res.text()}`);
  }
  console.log(`✓ reveal for job #${job.id} accepted by the evaluator service`);
}

const VERDICT = { 4: "JobCompleted(uint256,address,bytes32)", 5: "JobRejected(uint256,address,bytes32)" } as const;
const outcomes: number[] = [];
for (const job of jobs) {
  let state = 0;
  for (let i = 0; i < 180 && state < 4; i++) {
    state = Number((await view<readonly unknown[]>(abi.escrow, D.Escrow, "jobs", [job.id]))[10]);
    if (state < 4) await sleep(10_000);
  }
  if (state !== 4 && state !== 5) throw new Error(`job #${job.id}: no verdict from the evaluator service (state ${state})`);
  outcomes.push(state);
  const log = (await getLogs({ fromHeight: verdictFrom, address: D.Escrow, topic0: toEventSelector(VERDICT[state]) }))
    .find((l) => BigInt(l.topics[1]) === job.id);
  if (!log) throw new Error(`job #${job.id}: verdict log not found`);
  const by = getAddress(`0x${log.topics[2].slice(-40)}`);
  const label = `evaluator service ${state === 4 ? "APPROVES" : "REJECTS"} job #${job.id} (${state === 4 ? "seller paid" : "buyer refunded"})`;
  const tx = log.tx_hash.replace(/^0x/, ""); // same form as the other Tachi steps
  const gasUsed = Number((await client.getEvmReceipt(tx)).gas_used);
  steps.push({ step: label, actor: `evaluator-service ${by}`, tx, explorer: `${EXPLORER}/tx/${tx}`, gasUsed });
  console.log(`✓ ${label.padEnd(52)} ${by}`);
}

// ---------- 7. outcome feedback (ERC-8004), written by the buyer as a third party ----------

for (const [i, job] of jobs.entries()) {
  const outcome = outcomes[i] === 4 ? "completed" : "rejected";
  await step(`buyer records feedback: job #${job.id} ${outcome}`, buyer, {
    abi: abi.reputation, to: D.ReputationRegistry, fn: "giveFeedback", args: [agentId, outcome === "completed" ? 100n : 0n, 0, outcome, `job-${job.id}`, "", "", "0x" + "00".repeat(32)],
  });
}

// ---------- results, read back from chain ----------

const bal = async (a: Address) => Number(await view<bigint>(abi.usdc, D.MockUSDC, "balanceOf", [a])) / 1e6;
const states = await Promise.all(jobs.map(async (j) => (await view<readonly unknown[]>(abi.escrow, D.Escrow, "jobs", [j.id]))[10]));
const STATE = ["None", "Funded", "Submitted", "UnderEvaluation", "Completed", "Rejected", "Refunded"];
const summary = {
  jobs: jobs.map((j, i) => ({ jobId: String(j.id), request: j.request, state: STATE[Number(states[i])] })),
  balances: { buyer: await bal(buyer.address), WeatherBot: await bal(seller), escrow: await bal(D.Escrow) },
  feedbackEntries: Number(await view<bigint>(abi.reputation, D.ReputationRegistry, "getLastIndex", [agentId, buyer.address])),
};
console.log("\n" + JSON.stringify(summary, null, 2));

const record = {
  network: "tachi-signet", chainId: Number(EVM_CHAIN_ID), ranAt: new Date().toISOString(),
  note: "Buyer, sellers and deployer are team-run test agents. Verdicts were sent by role C's evaluator service (services/evaluator), not by this script.",
  actors: Object.fromEntries([deployer, ...evaluators, buyer, weatherBot, newsBot].map((a) => [a.name, a.address])),
  agentId: String(agentId), summary, steps,
};
const file = join(CONTRACTS_DIR, "deployments", `${EVM_CHAIN_ID}-demo.json`);
writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
console.log(`\nwrote ${file}`);
