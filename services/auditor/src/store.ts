/** SQLite cache of indexed chain data plus labels and statements (TRD 6.1). Node's built-in sqlite. */
import { DatabaseSync } from "node:sqlite";
import type { Address, Statement } from "@nocap/shared";
import type { RawLog } from "./etherscan.ts";
import type { AccountMeta, Transfer } from "./types.ts";

const SCHEMA = `
create table if not exists sync (chain_id integer, source text, to_block integer, primary key (chain_id, source));
create table if not exists logs (
  chain_id integer, address text, block integer, log_index integer, topic0 text, json text,
  primary key (chain_id, block, log_index));
create table if not exists transfers (
  chain_id integer, asset text, tx text, idx integer, from_addr text, to_addr text, amount text, block integer, time integer,
  primary key (chain_id, asset, tx, idx, from_addr, to_addr, amount));
create table if not exists accounts (
  chain_id integer, address text, first_seen integer, first_seen_block integer, first_seen_tx text,
  fetched_to_block integer, truncated integer, primary key (chain_id, address));
create table if not exists statements (
  statement_hash text primary key, chain_id integer, seller text, to_block integer, generated_at text, json text);
create table if not exists labels (
  statement_hash text, buyer text, label text, rule integer, link_type text, primary key (statement_hash, buyer));
`;

export interface AccountRow {
  firstSeen: number | null;
  firstSeenBlock: number | null;
  firstSeenTx: string | null;
  fetchedToBlock: number;
  truncated: boolean;
}

export class Store {
  private db: DatabaseSync;
  constructor(
    path: string,
    private chainId: number,
  ) {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  syncedTo(source: string): number | null {
    const r = this.db.prepare("select to_block from sync where chain_id = ? and source = ?").get(this.chainId, source) as
      | { to_block: number }
      | undefined;
    return r ? r.to_block : null;
  }

  setSynced(source: string, toBlock: number) {
    this.db
      .prepare("insert into sync values (?, ?, ?) on conflict do update set to_block = max(to_block, excluded.to_block)")
      .run(this.chainId, source, toBlock);
  }

  putLogs(logs: RawLog[]) {
    const st = this.db.prepare("insert or ignore into logs values (?, ?, ?, ?, ?, ?)");
    this.tx(() => {
      for (const l of logs)
        st.run(this.chainId, l.address.toLowerCase(), Number(l.blockNumber), Number(l.logIndex), l.topics[0]?.toLowerCase() ?? null, JSON.stringify(l));
    });
  }

  /** Raw logs of one contract (optionally one event) up to `toBlock`, in chain order. */
  logs(address: string, toBlock: number, topic0?: string): RawLog[] {
    const rows = this.db
      .prepare(
        `select json from logs where chain_id = ? and address = ? and block <= ? ${topic0 ? "and topic0 = ?" : ""} order by block, log_index`,
      )
      .all(...([this.chainId, address.toLowerCase(), toBlock, ...(topic0 ? [topic0.toLowerCase()] : [])] as (string | number)[])) as {
      json: string;
    }[];
    return rows.map((r) => JSON.parse(r.json) as RawLog);
  }

  putTransfers(ts: Transfer[]) {
    const st = this.db.prepare("insert or ignore into transfers values (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    this.tx(() => {
      for (const t of ts) st.run(this.chainId, t.asset, t.tx, t.index, t.from, t.to, t.amount.toString(), t.block, t.time);
    });
  }

  transfers(toBlock: number, asset?: "token" | "native"): Transfer[] {
    const rows = this.db
      .prepare(
        `select * from transfers where chain_id = ? and block <= ? ${asset ? "and asset = ?" : ""} order by block, idx, tx`,
      )
      .all(...([this.chainId, toBlock, ...(asset ? [asset] : [])] as number[])) as Record<string, never>[];
    return rows.map((r) => ({
      asset: r.asset,
      from: r.from_addr,
      to: r.to_addr,
      amount: BigInt(r.amount),
      tx: r.tx,
      block: r.block,
      index: r.idx,
      time: r.time,
    }));
  }

  account(address: Address): AccountRow | null {
    const r = this.db.prepare("select * from accounts where chain_id = ? and address = ?").get(this.chainId, address) as
      | Record<string, never>
      | undefined;
    if (!r) return null;
    return {
      firstSeen: r.first_seen,
      firstSeenBlock: r.first_seen_block,
      firstSeenTx: r.first_seen_tx,
      fetchedToBlock: r.fetched_to_block,
      truncated: r.truncated === 1,
    };
  }

  putAccount(address: Address, a: AccountRow) {
    this.db
      .prepare("insert or replace into accounts values (?, ?, ?, ?, ?, ?, ?)")
      .run(this.chainId, address, a.firstSeen, a.firstSeenBlock, a.firstSeenTx, a.fetchedToBlock, a.truncated ? 1 : 0);
  }

  /** Account metadata as of `toBlock`: an age first seen after it doesn't exist yet. */
  accountMeta(addresses: Address[], toBlock: number): Record<Address, AccountMeta> {
    const out: Record<Address, AccountMeta> = {};
    for (const a of addresses) {
      const r = this.account(a);
      if (r?.firstSeen != null && r.firstSeenBlock != null && r.firstSeenBlock <= toBlock) out[a] = { firstSeen: r.firstSeen };
    }
    return out;
  }

  putStatement(s: Statement) {
    this.tx(() => {
      this.db
        .prepare("insert or replace into statements values (?, ?, ?, ?, ?, ?)")
        .run(s.statementHash, s.chainId, s.seller, s.period.toBlock, s.generatedAt, JSON.stringify(s));
      const st = this.db.prepare("insert or replace into labels values (?, ?, ?, ?, ?)");
      for (const b of s.buyers) st.run(s.statementHash, b.address, b.label, b.rule, b.linkType ?? null);
    });
  }

  private tx(fn: () => void) {
    this.db.exec("begin");
    try {
      fn();
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }
}
