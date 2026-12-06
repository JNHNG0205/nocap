/** Minimal Etherscan v2 client: logs, native transfers and account age, always bounded by an end block. */

const API = "https://api.etherscan.io/v2/api";
const PAGE = 1000; // getLogs page size
const MAX_RESULTS = 10_000; // Etherscan's window for txlist / txlistinternal

export interface RawLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string; // hex
  timeStamp: string; // hex
  logIndex: string; // hex
  transactionHash: string;
}

export interface RawTx {
  blockNumber: string;
  timeStamp: string;
  hash: string;
  from: string;
  to: string;
  value: string;
  isError: string;
  transactionIndex?: string;
}

export interface Topics {
  topic0?: string;
  topic1?: string;
  topic2?: string;
}

/** What the indexer and CLI read from a chain. Etherscan on Sepolia; `TachiSource` on Tachi Signet. */
export interface ChainSource {
  blockNumber(): Promise<number>;
  blockTime(block: number): Promise<number>;
  ethCall(to: string, data: string, block: number): Promise<string>;
  logs(address: string, fromBlock: number, toBlock: number, topics?: Topics): Promise<RawLog[]>;
  txs(kind: "txlist" | "txlistinternal", address: string, toBlock: number): Promise<{ txs: RawTx[]; truncated: boolean }>;
  firstTokenTx(address: string, toBlock: number): Promise<RawTx | undefined>;
}

export class Etherscan implements ChainSource {
  private last = 0;
  constructor(
    private apiKey: string,
    private chainId: number,
    private minIntervalMs = 250,
  ) {}

  private async call<T>(params: Record<string, string | number>): Promise<T> {
    const qs = new URLSearchParams({ chainid: String(this.chainId), apikey: this.apiKey });
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      const body = (await (await fetch(`${API}?${qs}`)).json()) as { status?: string; message?: string; result: unknown; error?: { message?: string } };
      // Proxy (JSON-RPC) calls fail as `error`, or as status "0" with the reason in `result` (e.g. rate limits).
      if (params.module === "proxy" && !body.error && body.status !== "0") return body.result as T;
      if (body.status === "1") return body.result as T;
      if (Array.isArray(body.result) && /no (records|transactions) found/i.test(body.message ?? "")) return [] as T;
      const msg = String(body.error?.message ?? body.result ?? body.message);
      if (attempt < 5 && /rate limit|timeout|try again/i.test(msg)) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      throw new Error(`etherscan ${params.module}.${params.action}${params.address ? ` ${params.address}` : ""}: ${msg}`);
    }
  }

  async blockNumber(): Promise<number> {
    return Number(await this.call<string>({ module: "proxy", action: "eth_blockNumber" }));
  }

  async blockTime(block: number): Promise<number> {
    const b = await this.call<{ timestamp: string }>({
      module: "proxy",
      action: "eth_getBlockByNumber",
      tag: `0x${block.toString(16)}`,
      boolean: "false",
    });
    return Number(b.timestamp);
  }

  async ethCall(to: string, data: string, block: number): Promise<string> {
    return this.call<string>({ module: "proxy", action: "eth_call", to, data, tag: `0x${block.toString(16)}` });
  }

  /** All logs of `address` in [fromBlock, toBlock], optionally filtered by topics (ANDed). */
  async logs(address: string, fromBlock: number, toBlock: number, topics: Topics = {}): Promise<RawLog[]> {
    const filter: Record<string, string> = { ...topics };
    if (topics.topic0 && topics.topic1) filter.topic0_1_opr = "and";
    if (topics.topic0 && topics.topic2) filter.topic0_2_opr = "and";
    const out: RawLog[] = [];
    let from = fromBlock;
    for (;;) {
      const page = await this.call<RawLog[]>({
        module: "logs",
        action: "getLogs",
        address,
        fromBlock: from,
        toBlock,
        page: 1,
        offset: PAGE,
        ...filter,
      });
      if (page.length < PAGE) return dedupeLogs([...out, ...page]);
      // Full page: continue from its last block (re-reading that block, deduped below).
      const lastBlock = Number(page.at(-1)!.blockNumber);
      if (lastBlock === from) throw new Error(`more than ${PAGE} logs in block ${from}`);
      out.push(...page);
      from = lastBlock;
    }
  }

  /** Normal or internal transactions of `address` up to `toBlock`, oldest first. `truncated` if over Etherscan's window. */
  async txs(kind: "txlist" | "txlistinternal", address: string, toBlock: number) {
    const result = await this.call<RawTx[]>({
      module: "account",
      action: kind,
      address,
      startblock: 0,
      endblock: toBlock,
      page: 1,
      offset: MAX_RESULTS,
      sort: "asc",
    });
    return { txs: result, truncated: result.length >= MAX_RESULTS };
  }

  /** The account's first token transfer of any token, up to `toBlock`. */
  async firstTokenTx(address: string, toBlock: number): Promise<RawTx | undefined> {
    const r = await this.call<RawTx[]>({
      module: "account",
      action: "tokentx",
      address,
      startblock: 0,
      endblock: toBlock,
      page: 1,
      offset: 1,
      sort: "asc",
    });
    return r[0];
  }
}

function dedupeLogs(logs: RawLog[]): RawLog[] {
  const seen = new Set<string>();
  return logs.filter((l) => {
    const k = `${l.transactionHash}:${Number(l.logIndex)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
