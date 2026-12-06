/**
 * Indexes what the audit reads (TRD 6.1) into the store, then loads it back as ChainData.
 * Everything is bounded by `toBlock`, so the loaded data for a given toBlock never changes.
 */
import { decodeEventLog, encodeEventTopics, pad, toHex, type Hex as VHex } from "viem";
import { erc20TransferAbi, erc8004EventsAbi, escrowEventsAbi, feedbackOverrideAbi, type Address, type Hex } from "@nocap/shared";
import type { ChainSource, RawLog, RawTx } from "./etherscan.ts";
import type { Store } from "./store.ts";
import type { ChainData, Feedback, Job, Override, Transfer } from "./types.ts";

export interface Deployment {
  chainId: number;
  Escrow: string;
  MockUSDC: string;
  startBlock: number;
  /** ERC-8004 registries. Without them the audit has no identities or feedback. */
  identityRegistry?: string;
  reputationRegistry?: string;
  /** C's governed Feedback record (TRD 3.6), bound to `Escrow`. Without it no overrides are read. */
  Feedback?: string;
  /** C's governed SeedList anchor (TRD 6.4). */
  SeedList?: string;
}

const lc = (a: string) => a.toLowerCase() as Address;
const byStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const transferTopic = encodeEventTopics({ abi: erc20TransferAbi, eventName: "Transfer" })[0];
const registeredTopic = encodeEventTopics({ abi: erc8004EventsAbi, eventName: "Registered" })[0];
const feedbackTopic = encodeEventTopics({ abi: erc8004EventsAbi, eventName: "NewFeedback" })[0];
const overrideTopic = encodeEventTopics({ abi: feedbackOverrideAbi, eventName: "FeedbackOverridden" })[0];
const decode8004 = (l: RawLog) =>
  decodeEventLog({ abi: erc8004EventsAbi, data: l.data as VHex, topics: l.topics as [VHex, ...VHex[]] });

/** Fetches one filtered log query from block 0 (identities can predate the escrow), cached per query. */
async function syncQuery(es: ChainSource, store: Store, key: string, address: string, toBlock: number, topics: Record<string, string>) {
  const from = (store.syncedTo(key) ?? -1) + 1;
  if (from > toBlock) return;
  store.putLogs(await es.logs(address, from, toBlock, topics));
  store.setSynced(key, toBlock);
}

/** ERC-8004 identities registered by `parties`, and the feedback on them (TRD 6.1, 8). */
async function syncErc8004(es: ChainSource, store: Store, d: Deployment, parties: Address[], toBlock: number) {
  if (!d.identityRegistry || !d.reputationRegistry) return { agentIds: {}, feedback: [] };
  const owners = new Set(parties);
  for (const p of parties)
    await syncQuery(es, store, `registered:${p}`, d.identityRegistry, toBlock, { topic0: registeredTopic, topic2: pad(p) });
  const agentIds: Record<Address, string[]> = {};
  for (const l of store.logs(d.identityRegistry, toBlock, registeredTopic)) {
    const ev = decode8004(l);
    if (ev.eventName !== "Registered" || !owners.has(lc(ev.args.owner))) continue;
    (agentIds[lc(ev.args.owner)] ??= []).push(ev.args.agentId.toString());
  }
  const ids = [...new Set(Object.values(agentIds).flat())].sort(byStr);
  for (const id of ids)
    await syncQuery(es, store, `feedback:${id}`, d.reputationRegistry, toBlock, { topic0: feedbackTopic, topic1: pad(toHex(BigInt(id))) });
  const wanted = new Set(ids);
  const feedback: Feedback[] = [];
  for (const l of store.logs(d.reputationRegistry, toBlock, feedbackTopic)) {
    const ev = decode8004(l);
    if (ev.eventName !== "NewFeedback" || !wanted.has(ev.args.agentId.toString())) continue;
    feedback.push({
      agentId: ev.args.agentId.toString(),
      client: lc(ev.args.clientAddress),
      value: ev.args.value,
      valueDecimals: ev.args.valueDecimals,
      tag1: ev.args.tag1,
      tag2: ev.args.tag2,
      tx: l.transactionHash as Hex,
      block: Number(l.blockNumber),
      index: Number(l.logIndex),
    });
  }
  return { agentIds, feedback };
}

/** Fetches escrow and token logs from the last synced block up to `toBlock`. */
async function syncLogs(es: ChainSource, store: Store, d: Deployment, toBlock: number) {
  const escrowFrom = (store.syncedTo("escrow") ?? d.startBlock - 1) + 1;
  if (escrowFrom <= toBlock) {
    store.putLogs(await es.logs(d.Escrow, escrowFrom, toBlock));
    store.setSynced("escrow", toBlock);
  }
  const tokenFrom = (store.syncedTo("token") ?? d.startBlock - 1) + 1;
  if (tokenFrom <= toBlock) {
    const logs = await es.logs(d.MockUSDC, tokenFrom, toBlock, { topic0: transferTopic });
    store.putTransfers(
      logs.map((l) => {
        const { args } = decodeEventLog({ abi: erc20TransferAbi, data: l.data as VHex, topics: l.topics as [VHex, ...VHex[]] });
        return {
          asset: "token",
          from: lc(args.from),
          to: lc(args.to),
          amount: args.value,
          tx: l.transactionHash as Hex,
          block: Number(l.blockNumber),
          index: Number(l.logIndex),
          time: Number(l.timeStamp),
        } satisfies Transfer;
      }),
    );
    store.setSynced("token", toBlock);
  }
}

/** Rebuilds job state from escrow events (TRD 3.4), applied in chain order. */
export function jobsFromLogs(logs: RawLog[]): Job[] {
  const jobs = new Map<number, Job>();
  const ordered = [...logs].sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex));
  for (const l of ordered) {
    const ev = decodeEventLog({ abi: escrowEventsAbi, data: l.data as VHex, topics: l.topics as [VHex, ...VHex[]] });
    const id = Number(ev.args.jobId);
    const tx = l.transactionHash as Hex;
    if (ev.eventName === "JobFunded") {
      jobs.set(id, {
        jobId: id,
        buyer: lc(ev.args.buyer),
        seller: lc(ev.args.seller),
        amount: ev.args.amount,
        state: "Funded",
        fundTx: tx,
        fundBlock: Number(l.blockNumber),
        fundTime: Number(l.timeStamp),
      });
      continue;
    }
    const j = jobs.get(id);
    if (!j) throw new Error(`escrow event ${ev.eventName} for unknown job ${id}`);
    if (ev.eventName === "JobSubmitted") j.state = "Submitted";
    else if (ev.eventName === "EvaluationRequested") j.state = "UnderEvaluation";
    else {
      j.state = ev.eventName === "JobCompleted" ? "Completed" : ev.eventName === "JobRejected" ? "Rejected" : "Refunded";
      j.settleTx = tx;
      if (ev.eventName === "JobCompleted") j.confirmedByBuyer = lc(ev.args.by) === j.buyer;
    }
  }
  return [...jobs.values()].sort((a, b) => a.jobId - b.jobId);
}

function nativeTransfers(txs: RawTx[], internal: boolean): Transfer[] {
  const ordinal = new Map<string, number>();
  const out: Transfer[] = [];
  for (const t of txs) {
    const n = ordinal.get(t.hash) ?? 0;
    ordinal.set(t.hash, n + 1);
    if (t.isError !== "0" || !t.to || BigInt(t.value) === 0n) continue;
    out.push({
      asset: "native",
      from: lc(t.from),
      to: lc(t.to),
      amount: BigInt(t.value),
      tx: t.hash as Hex,
      block: Number(t.blockNumber),
      // Normal txs order by their index in the block; internal ones by position within their tx.
      index: internal ? n : Number(t.transactionIndex ?? 0),
      time: Number(t.timeStamp),
    });
  }
  return out;
}

/** Native transfers and first-seen (earliest normal, internal or token tx) for one account, up to `toBlock`. */
async function syncAccount(es: ChainSource, store: Store, a: Address, toBlock: number) {
  const known = store.account(a);
  if (known && known.fetchedToBlock >= toBlock) return known;
  const [normal, internal] = [await es.txs("txlist", a, toBlock), await es.txs("txlistinternal", a, toBlock)];
  const token = await es.firstTokenTx(a, toBlock);
  store.putTransfers([...nativeTransfers(normal.txs, false), ...nativeTransfers(internal.txs, true)]);
  const first = [normal.txs[0], internal.txs[0], token]
    .filter((t): t is RawTx => !!t)
    .sort((x, y) => Number(x.blockNumber) - Number(y.blockNumber) || byStr(x.hash, y.hash))[0];
  const row = {
    firstSeen: first ? Number(first.timeStamp) : null,
    firstSeenBlock: first ? Number(first.blockNumber) : null,
    firstSeenTx: first?.hash ?? null,
    fetchedToBlock: toBlock,
    truncated: normal.truncated || internal.truncated,
  };
  if (row.truncated) console.warn(`warning: ${a} has over 10,000 txs; history truncated. If it's a hub, add it to the hub list.`);
  store.putAccount(a, row);
  return row;
}

/** Governance outcome overrides (TRD 3.6, 8), every one up to toBlock. */
async function syncOverrides(es: ChainSource, store: Store, d: Deployment, toBlock: number): Promise<Override[]> {
  if (!d.Feedback) return [];
  await syncQuery(es, store, "overrides", d.Feedback, toBlock, { topic0: overrideTopic });
  return store.logs(d.Feedback, toBlock, overrideTopic).map((l) => {
    const ev = decodeEventLog({ abi: feedbackOverrideAbi, data: l.data as VHex, topics: l.topics as [VHex, ...VHex[]] });
    return {
      jobId: Number(ev.args.jobId),
      outcome: ev.args.outcome === 1 ? "completed" : "rejected",
      tx: l.transactionHash as Hex,
      block: Number(l.blockNumber),
      index: Number(l.logIndex),
    };
  });
}

/**
 * Indexes up to `toBlock` and returns the audit's chain data: all jobs, all token transfers, and native
 * transfers of every account within maxHops of a job party (TRD 6.1), never expanding past a hub.
 */
export async function indexChain(
  es: ChainSource,
  store: Store,
  d: Deployment,
  toBlock: number,
  hubs: Set<Address>,
  maxHops: number,
  /** ENSIP-28 accounts the seller declared (TRD 6.2): indexed like job parties, returned in `declared`. */
  declared: { seller: Address; accounts: Address[] } | null = null,
): Promise<ChainData> {
  await syncLogs(es, store, d, toBlock);
  const jobs = jobsFromLogs(store.logs(d.Escrow, toBlock));
  const tokens = store.transfers(toBlock, "token");

  const parties = [...new Set(jobs.flatMap((j) => [j.buyer, j.seller]))].sort(byStr);
  const accounts = new Set<Address>([...parties, ...(declared?.accounts ?? [])].filter((p) => !hubs.has(p)));
  let frontier = [...accounts].sort(byStr);
  for (let h = 0; h <= maxHops && frontier.length > 0; h++) {
    for (const a of frontier) await syncAccount(es, store, a, toBlock);
    if (h === maxHops) break;
    const inFrontier = new Set(frontier);
    const all = [...tokens, ...store.transfers(toBlock, "native")];
    const next = new Set<Address>();
    for (const t of all) {
      if (inFrontier.has(t.from) && !accounts.has(t.to) && !hubs.has(t.to)) next.add(t.to);
      if (inFrontier.has(t.to) && !accounts.has(t.from) && !hubs.has(t.from)) next.add(t.from);
    }
    frontier = [...next].sort(byStr);
    for (const a of frontier) accounts.add(a);
  }

  const erc8004 = await syncErc8004(es, store, d, parties, toBlock);
  const overrides = await syncOverrides(es, store, d, toBlock);
  const native = store.transfers(toBlock, "native").filter((t) => accounts.has(t.from) || accounts.has(t.to));
  const sortedAccounts = [...accounts].sort(byStr);
  return {
    chainId: d.chainId,
    fromBlock: d.startBlock,
    toBlock,
    asOf: await es.blockTime(toBlock),
    jobs,
    transfers: [...tokens, ...native],
    accounts: store.accountMeta(sortedAccounts, toBlock),
    declared: declared ? { [declared.seller]: declared.accounts } : {},
    ensNames: {}, // from E's ENS subnames once they exist
    ...erc8004,
    overrides,
  };
}
