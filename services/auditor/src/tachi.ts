/**
 * Tachi Signet as a ChainSource (TRD 2.1, 6.1). Tachi has no Ethereum JSON-RPC or Etherscan, so logs and
 * calls go through C's shared client (`/tachi_evmLogs` in 2,000-height windows, `evmCall`), and block times
 * through `/tachi_block` (CLAUDE.md, Tachi notes).
 *
 * - No native transfers: gas is paid in sats from VTXOs and contracts can't move native value, so the funding
 *   graph is the test ERC-20 only.
 * - First seen = the account's earliest MockUSDC transfer. That can only make an account look younger, so it
 *   leans to "unknown", never to a false "independent" (invariant 4).
 * - `evmCall` reads latest state. It is used only for MockUSDC `decimals()`, which never changes.
 */
import { createTachiClient, type ChainClient } from "@nocap/shared";
import { encodeEventTopics, pad, toHex, type Hex } from "viem";
import { erc20TransferAbi } from "@nocap/shared";
import type { ChainSource, RawLog, RawTx, Topics } from "./etherscan.ts";

const BASE = "https://rpc-signet.tachibtc.com";
const transferTopic = encodeEventTopics({ abi: erc20TransferAbi, eventName: "Transfer" })[0];

async function get<T>(path: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(20_000) });
    if (res.ok) return (await res.json()) as T;
    if (attempt < 4 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    throw new Error(`tachi GET ${path}: HTTP ${res.status} ${await res.text()}`);
  }
}

export class TachiSource implements ChainSource {
  private client: ChainClient = createTachiClient({});
  private times = new Map<number, number>();

  constructor(
    private token: string,
    private startBlock: number,
  ) {}

  async blockNumber() {
    return (await get<{ latest_block_height: number }>("/tachi_nodeInfo")).latest_block_height;
  }

  async blockTime(block: number) {
    let t = this.times.get(block);
    if (t === undefined) {
      const b = await get<{ height: number; time: number }>(`/tachi_block?height=${block}`);
      if (b.height !== block || !Number.isInteger(b.time)) throw new Error(`tachi: no time for height ${block}`);
      this.times.set(block, (t = b.time));
    }
    return t;
  }

  async ethCall(to: string, data: string, _block: number) {
    return this.client.call(to as Hex, data as Hex);
  }

  async logs(address: string, fromBlock: number, toBlock: number, topics: Topics = {}): Promise<RawLog[]> {
    const filter = [topics.topic0 ?? null, topics.topic1 ?? null, topics.topic2 ?? null] as (Hex | null)[];
    while (filter.length && filter.at(-1) === null) filter.pop();
    // Every contract we read on Tachi (escrow, MockUSDC, the lite ERC-8004 registries) was deployed at or
    // after startBlock (deployments/1413695561.json), so nothing earlier can hold its logs.
    const from = Math.max(fromBlock, this.startBlock);
    if (from > toBlock) return [];
    const logs = await this.client.getLogs({ address: address as Hex, topics: filter, fromBlock: BigInt(from), toBlock: BigInt(toBlock) });
    const out: RawLog[] = [];
    for (const l of logs) {
      const block = Number(l.blockNumber);
      out.push({
        address: l.address.toLowerCase(),
        topics: l.topics,
        data: l.data,
        blockNumber: toHex(block),
        timeStamp: toHex(await this.blockTime(block)),
        logIndex: toHex(l.logIndex),
        transactionHash: l.txHash.toLowerCase(),
      });
    }
    return out;
  }

  async txs() {
    return { txs: [], truncated: false };
  }

  /** The account's earliest MockUSDC transfer, in or out. */
  async firstTokenTx(address: string, toBlock: number): Promise<RawTx | undefined> {
    const a = pad(address.toLowerCase() as Hex);
    const sent = await this.logs(this.token, this.startBlock, toBlock, { topic0: transferTopic, topic1: a });
    const got = await this.logs(this.token, this.startBlock, toBlock, { topic0: transferTopic, topic2: a });
    const first = [...sent, ...got].sort((x, y) => Number(x.blockNumber) - Number(y.blockNumber) || Number(x.logIndex) - Number(y.logIndex))[0];
    if (!first) return undefined;
    return { blockNumber: String(Number(first.blockNumber)), timeStamp: String(Number(first.timeStamp)), hash: first.transactionHash, from: "", to: "", value: "0", isError: "0" };
  }
}
