/**
 * Sepolia end-to-end demo (PRD 10, TRD 12.1 steps 1-4) against the deployed escrow and the
 * official ERC-8004 registries: register two agents → discover one by capability → hire twice →
 * encrypted delivery → evaluator approves one job and rejects the other → feedback for both.
 *
 *   pnpm --filter @nocap/tachi-deploy demo:sepolia
 *
 * Team-run test actors: the Sepolia deployer (SEPOLIA_PRIVATE_KEY) funds gas; keys 1-5 of
 * TACHI_MNEMONIC are evaluator1, evaluator2, buyer, WeatherBot, NewsBot. Their Ethereum addresses
 * can differ from their Tachi addresses (Tachi derives from the x-only key). Evaluator: deterministic
 * checks only. Re-runnable: registered agents are reused, each run hires two new jobs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { x25519 } from "@noble/curves/ed25519.js";
import {
  bytesToHex,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  formatEther,
  getAddress,
  http,
  keccak256,
  pad,
  parseEther,
  toBytes,
  toHex,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { requireMnemonic, tachiKey } from "./keys.ts";
import { CONTRACTS_DIR, artifact } from "./tachi.ts";
import { evaluate, makeDelivery, specHashOf } from "./delivery.ts";

const D = JSON.parse(readFileSync(join(CONTRACTS_DIR, "deployments", "11155111.json"), "utf8"));
const IDENTITY = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as Address; // official ERC-8004, Sepolia
const REPUTATION = "0x8004B663056A597Dffe9eCcC1965A193B7388713" as Address;
const ETHERSCAN = "https://sepolia.etherscan.io";

const rpc = process.env.SEPOLIA_RPC_URL;
const deployerKey = process.env.SEPOLIA_PRIVATE_KEY as Hex | undefined;
if (!rpc || !deployerKey) throw new Error("set SEPOLIA_RPC_URL and SEPOLIA_PRIVATE_KEY in contracts/.env");
const transport = http(rpc);
const pub = createPublicClient({ chain: sepolia, transport });

const abi = {
  usdc: artifact("MockUSDC").abi,
  escrow: artifact("Escrow").abi,
  identity: JSON.parse(readFileSync(join(CONTRACTS_DIR, "out", "IdentityRegistryUpgradeable.sol", "IdentityRegistryUpgradeable.json"), "utf8")).abi as Abi,
  reputation: JSON.parse(readFileSync(join(CONTRACTS_DIR, "out", "ReputationRegistryUpgradeable.sol", "ReputationRegistryUpgradeable.json"), "utf8")).abi as Abi,
};

type Actor = { name: string; account: PrivateKeyAccount };
const m = requireMnemonic();
const fromIndex = (name: string, i: number): Actor => ({ name, account: privateKeyToAccount(bytesToHex(tachiKey(m, i).privateKey)) });
const deployer: Actor = { name: "deployer", account: privateKeyToAccount(deployerKey) };
const evaluators = [fromIndex("evaluator1", 1), fromIndex("evaluator2", 2)];
const buyer = fromIndex("buyer", 3);
const weatherBot = fromIndex("WeatherBot", 4);
const newsBot = fromIndex("NewsBot", 5);

const steps: { step: string; actor: string; tx: string; explorer: string; gasUsed: number }[] = [];
const record = (label: string, a: Actor, r: TransactionReceipt) => {
  steps.push({ step: label, actor: `${a.name} ${a.account.address}`, tx: r.transactionHash, explorer: `${ETHERSCAN}/tx/${r.transactionHash}`, gasUsed: Number(r.gasUsed) });
  console.log(`✓ ${label.padEnd(52)} ${a.name.padEnd(10)} tx ${r.transactionHash.slice(0, 18)}…`);
};

async function step(label: string, a: Actor, call: { abi: Abi; to: Address; fn: string; args: unknown[] }) {
  const wallet = createWalletClient({ account: a.account, chain: sepolia, transport });
  const { request } = await pub.simulateContract({ account: a.account, address: call.to, abi: call.abi, functionName: call.fn, args: call.args });
  const hash = await wallet.writeContract(request);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label}: reverted (${hash})`);
  record(label, a, r);
  return r;
}
const events = (r: TransactionReceipt, contractAbi: Abi) =>
  r.logs.flatMap((l) => {
    try {
      return [decodeEventLog({ abi: contractAbi, data: l.data, topics: l.topics })];
    } catch {
      return [];
    }
  });
const view = <T>(contractAbi: Abi, address: Address, fn: string, args: unknown[] = []) =>
  pub.readContract({ abi: contractAbi, address, functionName: fn, args }) as Promise<T>;

// ---------- 0. gas for the actors, test USDC for the buyer ----------

const deployerWallet = createWalletClient({ account: deployer.account, chain: sepolia, transport });
for (const a of [...evaluators, buyer, weatherBot, newsBot]) {
  if ((await pub.getBalance({ address: a.account.address })) >= parseEther("0.002")) continue;
  const hash = await deployerWallet.sendTransaction({ to: a.account.address, value: parseEther("0.005") });
  record(`fund ${a.name} with 0.005 ETH for gas`, deployer, await pub.waitForTransactionReceipt({ hash }));
}
await step("mint 100 mUSDC to buyer", deployer, { abi: abi.usdc, to: D.MockUSDC, fn: "mint", args: [buyer.account.address, 100_000_000n] });

// ---------- 1. register two agents on the official ERC-8004 registry ----------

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
const registeredEvent = abi.identity.find((x) => x.type === "event" && x.name === "Registered") as never;
for (const [a, uri, ctx] of [[weatherBot, "nocap://weatherbot", weatherContext], [newsBot, "nocap://newsbot", newsContext]] as const) {
  const existing = await pub.getLogs({ address: IDENTITY, event: registeredEvent, args: { owner: a.account.address } as never, fromBlock: BigInt(D.startBlock) });
  if (existing.length) console.log(`  ${a.name} already registered (agent #${(existing[0] as { args: { agentId: bigint } }).args.agentId}), reusing it`);
  else await step(`register ${a.name} (capabilities: ${JSON.parse(ctx).capabilities.join(",")})`, a, { abi: abi.identity, to: IDENTITY, fn: "register", args: [uri, meta(ctx)] });
}

// ---------- 2. discover a seller by capability from on-chain logs ----------

const metadataSetEvent = abi.identity.find((x) => x.type === "event" && x.name === "MetadataSet") as never;
const logs = await pub.getLogs({ address: IDENTITY, event: metadataSetEvent, args: { indexedMetadataKey: "capabilities" } as never, fromBlock: BigInt(D.startBlock) });
const matches = logs
  .map((l) => (l as unknown as { args: { agentId: bigint; metadataValue: Hex } }).args)
  .filter((a) => new TextDecoder().decode(toBytes(a.metadataValue)).split(",").includes("weather"));
const agentId = matches.at(-1)!.agentId;
const seller = getAddress(await view<Address>(abi.identity, IDENTITY, "ownerOf", [agentId]));
const agentContext = new TextDecoder().decode(toBytes(await view<Hex>(abi.identity, IDENTITY, "getMetadata", [agentId, "agent-context"])));
console.log(`  discovered agent #${agentId} with capability "weather" → ${seller} (${matches.length} weather agents since block ${D.startBlock})`);
if (seller !== weatherBot.account.address) throw new Error("discovery returned an agent that isn't our WeatherBot");

// ---------- 3. hire twice ----------

const buyerEncPub = x25519.getPublicKey(x25519.utils.randomSecretKey());
const now = Number((await pub.getBlock()).timestamp);
const requests = ["Forecast for Singapore on 2026-12-06", "Forecast for London on 2026-12-06"];
await step("buyer approves escrow for 2 mUSDC", buyer, { abi: abi.usdc, to: D.MockUSDC, fn: "approve", args: [D.Escrow, 2_000_000n] });
const jobs: { id: bigint; request: string; specHash: Hex; evaluator: Address }[] = [];
for (const request of requests) {
  const specHash = specHashOf(request, agentContext);
  const r = await step(`hire WeatherBot: "${request}" ($1)`, buyer, { abi: abi.escrow, to: D.Escrow, fn: "fund", args: [seller, 1_000_000n, BigInt(now + 3600), specHash, toHex(buyerEncPub)] });
  const funded = events(r, abi.escrow).find((e) => e.eventName === "JobFunded")!.args as unknown as { jobId: bigint; evaluator: Address };
  console.log(`  job #${funded.jobId}, evaluator ${funded.evaluator}`);
  jobs.push({ id: funded.jobId, request, specHash, evaluator: getAddress(funded.evaluator) });
}

// ---------- 4. deliver (job B = PRD scenario 8: data source down, wrong format) ----------

const bodies = [{ location: "Singapore", date: "2026-12-06", tempC: 31 }, { error: "upstream weather API unavailable" }];
const deliveries = [];
for (const [i, job] of jobs.entries()) {
  const d = await makeDelivery(bodies[i], buyerEncPub, { chainId: 11155111n, escrow: D.Escrow, jobId: job.id });
  deliveries.push(d);
  await step(`WeatherBot delivers job #${job.id} (encrypted, ${d.cid.slice(0, 12)}…)`, weatherBot, { abi: abi.escrow, to: D.Escrow, fn: "submit", args: [job.id, d.cid, d.ciphertextHash] });
}

// ---------- 5. buyer stays silent; seller requests evaluation ----------

for (const job of jobs) await step(`WeatherBot requests evaluation of job #${job.id}`, weatherBot, { abi: abi.escrow, to: D.Escrow, fn: "requestEvaluation", args: [job.id] });

// ---------- 6. the assigned evaluator decides ----------

for (const [i, job] of jobs.entries()) {
  const d = deliveries[i];
  const verdict = evaluate({ request: job.request, agentContext, specHash: job.specHash, ciphertextHash: d.ciphertextHash, buyerEncPub, job: { chainId: 11155111n, escrow: D.Escrow, jobId: job.id }, reveal: d.reveal });
  const assigned = evaluators.find((e) => e.account.address === job.evaluator);
  if (!assigned) throw new Error(`job #${job.id} evaluator ${job.evaluator} is not one of ours`);
  const reasonHash = keccak256(toBytes(JSON.stringify({ jobId: String(job.id), ...verdict, evaluator: "scripted deterministic checks (demo)" })));
  await step(`${assigned.name} ${verdict.pass ? "APPROVES" : "REJECTS"} job #${job.id} (${verdict.pass ? "seller paid" : "buyer refunded"})`, assigned, {
    abi: abi.escrow, to: D.Escrow, fn: verdict.pass ? "complete" : "reject", args: [job.id, reasonHash],
  });
}

// ---------- 7. outcome feedback on the official ERC-8004 Reputation Registry ----------

for (const [i, job] of jobs.entries()) {
  const outcome = i === 0 ? "completed" : "rejected";
  await step(`buyer records feedback: job #${job.id} ${outcome}`, buyer, {
    abi: abi.reputation, to: REPUTATION, fn: "giveFeedback", args: [agentId, outcome === "completed" ? 100n : 0n, 0, outcome, `job-${job.id}`, "", "", pad("0x00")],
  });
}

// ---------- results, read back from chain ----------

const STATE = ["None", "Funded", "Submitted", "UnderEvaluation", "Completed", "Rejected", "Refunded"];
const bal = async (a: Address) => Number(await view<bigint>(abi.usdc, D.MockUSDC, "balanceOf", [a])) / 1e6;
const summary = {
  jobs: await Promise.all(jobs.map(async (j) => ({ jobId: String(j.id), request: j.request, state: STATE[Number((await view<readonly unknown[]>(abi.escrow, D.Escrow, "jobs", [j.id]))[10])] }))),
  balances: { buyer: await bal(buyer.account.address), WeatherBot: await bal(seller), escrow: await bal(D.Escrow) },
  feedbackEntries: Number(await view<bigint>(abi.reputation, REPUTATION, "getLastIndex", [agentId, buyer.account.address])),
  deployerEthLeft: formatEther(await pub.getBalance({ address: deployer.account.address })),
};
console.log("\n" + JSON.stringify(summary, null, 2));

const file = join(CONTRACTS_DIR, "deployments", "11155111-demo.json");
writeFileSync(file, JSON.stringify({
  network: "sepolia", chainId: 11155111, ranAt: new Date().toISOString(),
  note: "All actors are team-run test agents. Evaluator ran scripted deterministic checks only.",
  identityRegistry: IDENTITY, reputationRegistry: REPUTATION,
  actors: Object.fromEntries([deployer, ...evaluators, buyer, weatherBot, newsBot].map((a) => [a.name, a.account.address])),
  agentId: String(agentId), summary, steps,
}, null, 2) + "\n");
console.log(`\nwrote ${file}`);
