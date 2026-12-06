/**
 * D's PRD 7 scenario manifest (services/agents/scenarios/manifest.json) replayed step by step, in D's order and
 * with D's funding, must give D's `expected` statement. This is the same plan the Sepolia seeding runs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalJson, type Address, type Hex } from "@nocap/shared";
import { audit } from "../src/audit.ts";
import type { AuditConfig, ChainData, HubList, Job, SeedList, Transfer } from "../src/types.ts";

interface Wallet { id: string; kind: string; hdIndex?: number; hubType?: string; count?: number; label?: string; linkType?: string }
interface Step { do: string; from?: string; to?: string; usd?: number; buyer?: string; seller?: string; count?: number; confirm?: boolean; outage?: boolean }
interface Manifest { expected: { seller: string; totals: Record<string, number>; independentBuyers: number }; wallets: Wallet[]; steps: Step[] }

const manifest: Manifest = JSON.parse(readFileSync(new URL("../../agents/scenarios/manifest.json", import.meta.url), "utf8"));

const USD = 1_000_000n;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const ZERO = addr(0);
const ESCROW = addr(0xe5c0);

// Stable wallets get one address each; fresh buyers with `count` get that many.
const wallets = new Map<string, Address[]>();
let fresh = 0x4000;
for (const w of manifest.wallets) {
  wallets.set(w.id, w.hdIndex !== undefined ? [addr(0x3000 + w.hdIndex)] : Array.from({ length: w.count ?? 1 }, () => addr(++fresh)));
}
const one = (id: string) => wallets.get(id)![0];

function replay(): ChainData {
  let block = 100, time = 1_780_000_000, txn = 0;
  const transfers: Transfer[] = [];
  const jobs: Job[] = [];
  const tx = (): Hex => {
    block += 1;
    time += 12;
    return `0x${(++txn).toString(16).padStart(64, "0")}`;
  };
  const pay = (asset: Transfer["asset"], from: Address, to: Address, amount: bigint, hash = tx()) =>
    transfers.push({ asset, from, to, amount, tx: hash, block, index: 0, time });

  for (const s of manifest.steps) {
    if (s.do === "gas") for (const [id, as] of wallets) if (id !== s.from) for (const a of as) pay("native", one(s.from!), a, 10n ** 16n);
    if (s.do === "mint") pay("token", ZERO, one(s.to!), BigInt(s.usd!) * USD);
    if (s.do === "transfer") for (const to of wallets.get(s.to!)!) pay("token", one(s.from!), to, BigInt(s.usd!) * USD);
    if (s.do === "jobs") {
      for (const buyer of wallets.get(s.buyer!)!) {
        for (let i = 0; i < s.count!; i++) {
          const seller = one(s.seller!);
          const fundTx = tx();
          const fund = { block, time };
          pay("token", buyer, ESCROW, USD, fundTx);
          const settleTx = tx();
          const state = s.outage ? "Rejected" : "Completed";
          pay("token", ESCROW, state === "Completed" ? seller : buyer, USD, settleTx);
          jobs.push({ jobId: jobs.length + 1, buyer, seller, amount: USD, state, fundTx, fundBlock: fund.block, fundTime: fund.time, settleTx, confirmedByBuyer: state === "Completed" ? s.confirm : undefined });
        }
      }
    }
  }
  return { chainId: 11155111, fromBlock: 100, toBlock: block, asOf: time, jobs, transfers, accounts: {}, declared: {}, ensNames: {}, agentIds: {}, feedback: [], overrides: [] };
}

const hubList: HubList = {
  version: 1,
  hubs: [
    { address: ZERO, type: "mint", name: "token mint" },
    { address: ESCROW, type: "escrow", name: "NoCap escrow" },
    ...manifest.wallets.filter((w) => w.hubType).map((w) => ({ address: one(w.id), type: w.hubType!, name: w.id })),
  ],
};
const seedList: SeedList = { version: 1, sellers: manifest.wallets.filter((w) => w.kind === "seed-seller").map((w) => one(w.id)) };
const config: AuditConfig = JSON.parse(readFileSync(new URL("../../../config/audit-config.json", import.meta.url), "utf8"));
const seller = one(manifest.expected.seller);
const run = (data: ChainData) => audit({ seller, data, hubList, seedList, config, auditorVersion: "git:test", decimals: 6 });

test("D's manifest: replayed in D's order, gives D's expected PRD 7 statement", () => {
  const s = run(replay());
  assert.deepEqual(s.totals, { ...manifest.expected.totals, pending: 0 });
  assert.equal(s.independentBuyers, manifest.expected.independentBuyers);

  const byAddr = new Map(s.buyers.map((b) => [b.address, b]));
  for (const w of manifest.wallets.filter((w) => w.kind === "buyer" && w.label && w.label !== "unknown")) {
    for (const a of wallets.get(w.id)!) assert.equal(byAddr.get(a)?.label, w.label, w.id);
  }
  // Scenario 4: NewsBot buys first, WeatherBot buys back. Swapped, not self-paid.
  const news = byAddr.get(one("newsbot"))!;
  assert.deepEqual([news.label, news.linkType], ["linked", "swapped"]);
  // Scenario 2: the deliberate WeatherBot → s2-buyer transfer is the evidence.
  assert.deepEqual(byAddr.get(one("s2-buyer"))!.evidence.map((e) => [e.from, e.to]), [[seller, one("s2-buyer")]]);
});

test("D's manifest: two runs give byte-identical output", () => {
  assert.equal(canonicalJson(run(replay())), canonicalJson(run(replay())));
});
