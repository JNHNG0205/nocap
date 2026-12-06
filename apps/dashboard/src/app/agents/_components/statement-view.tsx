// The revenue statement (TRD 6.6, 6.7, 11): lines expandable to the buyers behind them, evidence paths for
// linked buyers, the reputation view (TRD 8) and the hub list the audit used (TRD 6.3). Renders only what
// the statement holds; nothing is computed here except grouping.
import type { Statement, StatementBuyer } from '@nocap/shared/statement'
import { statementLines, type Hub, type HubList, type Line } from '@/lib/statement'
import { Addr, Badge, HubBadge, Tx, money, type AddrTags, type Explorer } from './bits'

const RULES: Record<number, string> = {
  1: 'funding path from the seller group',
  2: 'tight payment loop with the seller group',
  3: 'aged ENS name, or ERC-8004 feedback from 2+ independent sources',
  4: 'completed jobs with 3+ independent sellers',
  5: 'funding traces to an aged origin outside the seller group',
  6: 'nothing proves a link or independence',
}

export function tagsFor(s: Statement, hubList: HubList | null): AddrTags {
  const roles = new Map([...(s.declaredAccounts ?? []).map((a) => [a.toLowerCase(), 'declared account'] as const), [s.seller.toLowerCase(), 'seller'] as const])
  return { roles, hubs: hubList ? new Map(hubList.hubs.map((h) => [h.address.toLowerCase(), h])) : undefined }
}

export function StatementView({ s, hubList, explorer }: { s: Statement; hubList: HubList | null; explorer: Explorer }) {
  const tags = tagsFor(s, hubList)
  const capApplies = s.independentBuyers >= Number(s.config.capMinBuyers)
  return (
    <div className="grid gap-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Headline k="Real revenue" v={money(s.totals.real)} sub={`of ${money(s.totals.claimed)} claimed`} />
        <Headline k="Independent buyers" v={String(s.independentBuyers)} sub={capApplies ? `per-buyer cap ${s.config.buyerCap} applied` : `fewer than ${s.config.capMinBuyers}: no per-buyer cap applied`} />
        <Headline k="Net inflow" v={money(s.netInflow)} sub="into the seller group from outside it; real can't exceed it" />
      </div>
      <p className="text-sm text-zinc-500">
        Seller <Addr a={s.seller} explorer={explorer} tags={tags} />
        {s.ensName && <> (<span className="font-mono">{s.ensName}</span>)</>} · chain {s.chainId} · blocks {s.period.fromBlock}–{s.period.toBlock} · auditor{' '}
        <code>{s.auditorVersion}</code>
        {s.declaredAccounts && (
          <>
            {' '}· ENSIP-28 accounts in the seller group:{' '}
            {s.declaredAccounts.map((a) => <Addr key={a} a={a} explorer={explorer} tags={tags} />)}
          </>
        )}
      </p>

      <section>
        <h3 className="font-semibold">Statement lines</h3>
        <p className="text-sm text-zinc-500">Open a line to see the buyers behind it; open a buyer for its jobs and, if linked, the evidence path.</p>
        <div className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {statementLines(s).map((l) => <LineRow key={l.key} line={l} explorer={explorer} tags={tags} />)}
        </div>
      </section>

      <Reputation s={s} explorer={explorer} tags={tags} />
      <AuditInputs s={s} hubList={hubList} explorer={explorer} />
    </div>
  )
}

function Headline({ k, v, sub }: { k: string; v: string; sub: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="text-sm text-zinc-500">{k}</div>
      <div className="text-2xl font-semibold">{v}</div>
      <div className="text-xs text-zinc-500">{sub}</div>
    </div>
  )
}

function LineRow({ line, explorer, tags }: { line: Line; explorer: Explorer; tags: AddrTags }) {
  const strong = line.key === 'real' || line.key === 'claimed'
  return (
    <details className="group px-4 py-2">
      <summary className="flex cursor-pointer items-baseline gap-3">
        <span className={`w-28 ${strong ? 'font-semibold' : ''}`}>{line.title}</span>
        <span className={`w-24 text-right tabular-nums ${strong ? 'font-semibold' : ''}`}>{money(line.amount)}</span>
        <span className="text-xs text-zinc-500">
          {line.buyers.length} buyer{line.buyers.length === 1 ? '' : 's'} · {line.rule}
        </span>
      </summary>
      <div className="mt-2 grid gap-1 pl-4 text-sm">
        {line.buyers.length === 0 && !line.unattributed && <p className="text-zinc-500">No buyers on this line.</p>}
        {line.buyers.map((x) => <BuyerRow key={x.buyer.address} b={x.buyer} amount={x.amount} note={x.note} explorer={explorer} tags={tags} />)}
        {line.unattributed && (
          <p>
            <span className="tabular-nums">{money(line.unattributed.amount)}</span> <span className="text-zinc-500">{line.unattributed.note}</span>
          </p>
        )}
      </div>
    </details>
  )
}

function LabelBadge({ b }: { b: StatementBuyer }) {
  const tone = b.label === 'linked' ? 'red' : b.label === 'independent' ? 'green' : 'zinc'
  return (
    <Badge tone={tone} title={`TRD 6.5 rule ${b.rule}: ${RULES[b.rule]}`}>
      {b.label}
      {b.linkType ? ` (${b.linkType})` : ''} · rule {b.rule}
    </Badge>
  )
}

function BuyerRow({ b, amount, note, explorer, tags }: { b: StatementBuyer; amount: number; note?: string; explorer: Explorer; tags: AddrTags }) {
  return (
    <details className="rounded border border-zinc-100 px-2 py-1 dark:border-zinc-900">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2">
        <span className="w-20 text-right tabular-nums">{money(amount)}</span>
        <Addr a={b.address} explorer={explorer} tags={{ hubs: tags.hubs }} />
        <LabelBadge b={b} />
        {b.unconfirmed && <Badge tone="amber" title="Completed after the seller requested evaluation and the delivery passed. Never changes the label (PRD 7 scenarios 6, 7).">never confirmed {b.unconfirmed} job{b.unconfirmed === 1 ? '' : 's'}</Badge>}
        {note && <span className="text-xs text-zinc-500">{note}</span>}
      </summary>
      <div className="mt-2 grid gap-3 pb-2 pl-4">
        <p className="text-xs text-zinc-500">
          TRD 6.5 rule {b.rule}: {RULES[b.rule]}. Completed {money(b.amount)}
          {b.counted !== undefined && <>, counted as real {money(b.counted)}</>}.
        </p>
        {b.label === 'linked' && <Evidence b={b} explorer={explorer} tags={tags} />}
        <table className="text-xs">
          <thead className="text-left text-zinc-500">
            <tr><th className="pr-4 font-normal">Job</th><th className="pr-4 font-normal">State</th><th className="pr-4 font-normal">Amount</th><th className="pr-4 font-normal">Fund tx</th><th className="font-normal">Settle tx</th></tr>
          </thead>
          <tbody>
            {b.jobs.map((j) => (
              <tr key={j.jobId}>
                <td className="pr-4">#{j.jobId}</td>
                <td className="pr-4">{j.state}</td>
                <td className="pr-4 tabular-nums">{money(j.amount)}</td>
                <td className="pr-4"><Tx h={j.fundTx} explorer={explorer} /></td>
                <td><Tx h={j.settleTx} explorer={explorer} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/** TRD 11 evidence path view: the stored transfers that prove the link (invariant 4). */
function Evidence({ b, explorer, tags }: { b: StatementBuyer; explorer: Explorer; tags: AddrTags }) {
  if (b.evidence.length === 0) return <p className="text-xs text-red-600">Linked without an evidence path: this statement breaks invariant 4.</p>
  return (
    <div>
      <div className="text-xs font-semibold">Evidence path ({b.evidence.length} hop{b.evidence.length === 1 ? '' : 's'})</div>
      <ol className="mt-1 grid list-decimal gap-1 pl-5 text-xs">
        {b.evidence.map((h, i) => (
          <li key={`${h.tx}-${i}`}>
            <span className="inline-flex flex-wrap items-center gap-1">
              <Addr a={h.from} explorer={explorer} tags={tags} /> → <Addr a={h.to} explorer={explorer} tags={tags} /> · <Tx h={h.tx} explorer={explorer} />
              {h.jobId !== undefined && <span className="text-zinc-500">(escrow job #{h.jobId})</span>}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Reputation({ s, explorer, tags }: { s: Statement; explorer: Explorer; tags: AddrTags }) {
  const r = s.reputation
  const pct = (v: number | null) => (v === null ? 'n/a' : `${v}%`)
  return (
    <section>
      <h3 className="font-semibold">Reputation (TRD 8)</h3>
      <p className="text-sm text-zinc-500">
        ERC-8004 feedback counted only when its client paid that settled job. Raw: every entry weighs the same. Weighted: by buyer label ({Object.entries((s.config.feedbackWeights ?? {}) as Record<string, number>).map(([k, v]) => `${k} ${v}`).join(', ')}), then the per-buyer cap.
        {r.agentIds.length > 0 && <> Agent IDs: {r.agentIds.join(', ')}.</>} Ignored feedback: {r.ignored}.
      </p>
      <div className="mt-2 grid gap-4 sm:grid-cols-2">
        <Headline k="Raw outcome score" v={pct(r.rawScore)} sub={`${r.entries.filter((e) => e.outcome === 'completed').length} of ${r.entries.length} entries completed`} />
        <Headline k="Weighted score" v={pct(r.weightedScore)} sub="what NoCap displays as reputation" />
      </div>
      {r.entries.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-500">No counted feedback entries.</p>
      ) : (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer">{r.entries.length} feedback entries</summary>
          <table className="mt-2 w-full text-xs">
            <thead className="text-left text-zinc-500">
              <tr><th className="font-normal">Job</th><th className="font-normal">Client</th><th className="font-normal">Outcome</th><th className="font-normal">Label</th><th className="font-normal">Weight</th><th className="font-normal">Feedback tx</th></tr>
            </thead>
            <tbody>
              {r.entries.map((e) => (
                <tr key={e.jobId} className={e.overrideTx ? 'bg-amber-50 dark:bg-amber-950' : ''}>
                  <td>#{e.jobId}</td>
                  <td><Addr a={e.client} explorer={explorer} tags={{ hubs: tags.hubs }} /></td>
                  <td>
                    {e.outcome}
                    {e.overrideTx && (
                      <span className="ml-1">
                        <Badge tone="amber" title="A governance verdict override replaced the escrow outcome. Funds never move (TRD 3.6).">governance override</Badge> <Tx h={e.overrideTx} explorer={explorer} />
                      </span>
                    )}
                  </td>
                  <td>{e.label}</td>
                  <td>{e.weight}</td>
                  <td><Tx h={e.tx} explorer={explorer} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  )
}

/** The config and hub list the audit ran with (TRD 6.3, 6.5, 12.3): published with every statement. */
function AuditInputs({ s, hubList, explorer }: { s: Statement; hubList: HubList | null; explorer: Explorer }) {
  return (
    <section className="grid gap-3">
      <h3 className="font-semibold">Audit inputs</h3>
      <div className="text-sm">
        <div className="text-zinc-500">Thresholds (config)</div>
        <code className="block break-all text-xs">{JSON.stringify(s.config)}</code>
      </div>
      <div className="text-sm">
        <div className="text-zinc-500">
          Hub list <code className="text-xs">{s.hubListHash}</code>
        </div>
        {hubList ? (
          <ul className="mt-1 grid gap-1">
            {hubList.hubs.map((h: Hub) => (
              <li key={h.address} className="flex flex-wrap items-center gap-2">
                <Addr a={h.address} explorer={explorer} />
                <HubBadge hub={h} />
                <span className="text-xs text-zinc-500">{h.name}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-zinc-500">The hub list in this build doesn&apos;t hash to the statement&apos;s hubListHash, so hub types aren&apos;t shown.</p>
        )}
      </div>
    </section>
  )
}
