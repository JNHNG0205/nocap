// The revenue statement as a till receipt (TRD 6.6, 6.7, 11): claimed sales grouped by verdict, self-paid and
// swapped printed VOID, refunds as returns, the bottom line REAL. Every line opens to its buyers; a linked buyer
// opens to its evidence path. Also the reputation view (TRD 8) and the audit inputs (TRD 6.3). Renders only what
// the statement holds; nothing is computed here except grouping.
import type { Statement, StatementBuyer } from '@nocap/shared/statement'
import { statementLines, type Hub, type HubList, type Line } from '@/lib/statement'
import { IconArrow, IconChevron } from '../../_components/icons'
import { GapBars, Leader, Panel, Slip, Tag } from '../../_components/receipt'
import { Addr, HubBadge, Tx, money, type AddrTags, type Explorer } from './bits'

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

/** How each verdict prints on the slip. VOID and returns are the only red on the page. */
const PRINT: Record<Line['key'], { mark?: 'VOID' | 'RETURN'; label: string; note: string }> = {
  claimed: { label: 'Claimed sales', note: 'every funded escrow job' },
  refunded: { mark: 'RETURN', label: 'Refunded', note: 'rejected or refunded to the buyer' },
  pending: { label: 'Pending', note: 'funded, not settled yet' },
  selfPaid: { mark: 'VOID', label: 'Self-paid', note: 'buyer funded from the seller group (TRD 6.5 rule 1)' },
  swapped: { mark: 'VOID', label: 'Swapped', note: 'tight payment loop with the seller group (TRD 6.5 rule 2)' },
  unverified: { label: 'Unverified', note: 'unknown buyers, plus anything over the per-buyer cap or net inflow' },
  real: { label: 'Real', note: 'completed jobs from independent buyers, after the per-buyer cap' },
}

/** The receipt column. `source` is the audit-link line printed in the slip's header. */
export function Receipt({ s, hubList, explorer, source }: { s: Statement; hubList: HubList | null; explorer: Explorer; source?: React.ReactNode }) {
  const tags = tagsFor(s, hubList)
  const lines = statementLines(s)
  const claimed = lines.find((l) => l.key === 'claimed')!
  const real = lines.find((l) => l.key === 'real')!
  const verdicts = lines.filter((l) => l.key !== 'claimed' && l.key !== 'real')
  const capApplies = s.independentBuyers >= Number(s.config.capMinBuyers)
  return (
    <Slip print>
      <header className="text-center">
        <p className="text-base font-semibold tracking-wide">{s.ensName ?? 'Revenue statement'}</p>
        <p className="mt-1 text-xs text-ink-2">
          Revenue statement · chain {s.chainId} · blocks <span className="font-mono">{s.period.fromBlock}–{s.period.toBlock}</span>
        </p>
        <p className="mt-0.5 text-xs text-ink-2">
          Seller <Addr a={s.seller} explorer={explorer} />
        </p>
        {source && <div className="mt-0.5 text-xs text-ink-2">{source}</div>}
      </header>

      <div className="rule-dash mt-4 pt-3">
        <LineRow line={claimed} explorer={explorer} tags={tags} strong />
      </div>
      <p className="mt-3 mb-1 text-xs text-ink-2">Of which, by verdict:</p>
      <div className="grid">
        {verdicts.map((l) => (
          <LineRow key={l.key} line={l} explorer={explorer} tags={tags} />
        ))}
      </div>

      <div className="rule-double mt-4 pt-3">
        <LineRow line={real} explorer={explorer} tags={tags} total />
      </div>

      <div className="mt-4 grid grid-cols-[4rem_1fr] items-center gap-x-3 text-xs text-ink-2">
        <div className="grid gap-1.5 leading-[10px]">
          <span>Claimed</span>
          <span>Real</span>
        </div>
        <GapBars claimed={s.totals.claimed} real={s.totals.real} max={s.totals.claimed} />
      </div>

      <div className="rule-dash mt-5 grid gap-1 pt-3 text-sm">
        <Leader label="Independent buyers" value={s.independentBuyers} />
        <p className="text-xs text-ink-2">
          {capApplies ? `Per-buyer cap of ${s.config.buyerCap} applied.` : `Fewer than ${s.config.capMinBuyers}, so no per-buyer cap applied.`}
        </p>
        <Leader className="mt-1" label="Net inflow" value={money(s.netInflow)} />
        <p className="text-xs text-ink-2">Into the seller group from outside it. Real revenue can&apos;t exceed it.</p>
      </div>

      {s.declaredAccounts && s.declaredAccounts.length > 0 && (
        <div className="mt-3 text-xs text-ink-2">
          ENSIP-28 accounts in the seller group:{' '}
          <span className="inline-flex flex-wrap gap-x-2">
            {s.declaredAccounts.map((a) => (
              <Addr key={a} a={a} explorer={explorer} />
            ))}
          </span>
        </div>
      )}

      <footer className="rule-dash mt-5 pt-3 text-center text-xs text-ink-2">
        <p>
          Auditor <code className="break-all">{s.auditorVersion}</code>
        </p>
        <p className="mt-0.5 break-all font-mono" title={s.statementHash}>
          {s.statementHash}
        </p>
      </footer>
    </Slip>
  )
}

function LineRow({ line, explorer, tags, strong, total }: { line: Line; explorer: Explorer; tags: AddrTags; strong?: boolean; total?: boolean }) {
  const p = PRINT[line.key]
  const red = p.mark !== undefined
  const n = line.buyers.length
  return (
    <details className="group">
      <summary className="rounded-[2px] py-1.5 hover:bg-counter/60">
        <span className={`leader ${total ? '[grid-template-columns:minmax(0,auto)_minmax(1rem,1fr)_auto]' : ''}`}>
          <span className="flex min-w-0 items-center gap-1.5">
            <IconChevron className="chev size-3.5 text-ink-2" />
            {p.mark && <span className="stamp">{p.mark}</span>}
            <span className={`${total ? 'text-sm font-semibold tracking-wide' : strong ? 'font-semibold' : ''} ${red ? 'text-stamp' : ''}`}>{total ? 'REAL' : p.label}</span>
          </span>
          <span className="dots" aria-hidden />
          <span className={`fig ${total ? 'text-6xl font-semibold tracking-tight' : strong ? 'font-semibold' : ''} ${red ? 'text-stamp' : ''}`}>{money(line.amount)}</span>
        </span>
        <span className="block pl-5 text-xs text-ink-2">
          {p.note} · {n} buyer{n === 1 ? '' : 's'}
        </span>
      </summary>
      <div className="mb-3 ml-5 mt-1 grid gap-1 border-l border-rule pl-3 text-sm">
        {n === 0 && !line.unattributed && <p className="text-ink-2">No buyers on this line.</p>}
        {line.buyers.map((x) => (
          <BuyerRow key={x.buyer.address} b={x.buyer} amount={x.amount} note={x.note} explorer={explorer} tags={tags} />
        ))}
        {line.unattributed && (
          <div className="leader">
            <span className="text-xs text-ink-2">{line.unattributed.note}</span>
            <span className="dots" aria-hidden />
            <span className="fig">{money(line.unattributed.amount)}</span>
          </div>
        )}
      </div>
    </details>
  )
}

function LabelTag({ b }: { b: StatementBuyer }) {
  return (
    <Tag tone={b.label === 'linked' ? 'stamp' : b.label === 'independent' ? 'ink' : 'muted'} title={`TRD 6.5 rule ${b.rule}: ${RULES[b.rule]}`}>
      {b.label}
      {b.linkType ? ` (${b.linkType})` : ''} · rule {b.rule}
    </Tag>
  )
}

function BuyerRow({ b, amount, note, explorer, tags }: { b: StatementBuyer; amount: number; note?: string; explorer: Explorer; tags: AddrTags }) {
  return (
    <details className="group/b">
      <summary className="rounded-[2px] py-1 hover:bg-counter/60">
        <span className="grid grid-cols-[minmax(0,1fr)_var(--fig)] items-baseline gap-x-2">
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            <IconChevron className="chev size-3 text-ink-2" />
            <Addr a={b.address} explorer={explorer} tags={{ hubs: tags.hubs }} />
            <LabelTag b={b} />
            {b.unconfirmed ? (
              <Tag tone="muted" title="Completed after the seller requested evaluation and the delivery passed. Never changes the label (PRD 7 scenarios 6, 7).">
                never confirmed {b.unconfirmed} job{b.unconfirmed === 1 ? '' : 's'}
              </Tag>
            ) : null}
          </span>
          <span className="fig text-sm">{money(amount)}</span>
        </span>
        {note && <span className="block pl-4 text-xs text-ink-2">{note}</span>}
      </summary>
      <div className="mb-2 ml-4 mt-1 grid gap-3 text-xs">
        <p className="text-ink-2">
          TRD 6.5 rule {b.rule}: {RULES[b.rule]}. Completed {money(b.amount)}
          {b.counted !== undefined && <>, counted as real {money(b.counted)}</>}.
        </p>
        {b.label === 'linked' && <Evidence b={b} explorer={explorer} tags={tags} />}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[22rem] whitespace-nowrap">
            <thead className="text-left text-ink-2">
              <tr>
                <th className="py-0.5 pr-3 font-normal">Job</th>
                <th className="pr-3 font-normal">State</th>
                <th className="pr-3 text-right font-normal">Amount</th>
                <th className="pr-3 font-normal">Fund tx</th>
                <th className="font-normal">Settle tx</th>
              </tr>
            </thead>
            <tbody>
              {b.jobs.map((j) => (
                <tr key={j.jobId} className="border-t border-rule/60">
                  <td className="py-0.5 pr-3 font-mono">#{j.jobId}</td>
                  <td className={`pr-3 ${j.state === 'Rejected' || j.state === 'Refunded' ? 'text-stamp' : ''}`}>{j.state}</td>
                  <td className="fig pr-3">{money(j.amount)}</td>
                  <td className="pr-3">
                    <Tx h={j.fundTx} explorer={explorer} />
                  </td>
                  <td>
                    <Tx h={j.settleTx} explorer={explorer} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  )
}

/** TRD 11 evidence path view: the stored transfers that prove the link (invariant 4). */
function Evidence({ b, explorer, tags }: { b: StatementBuyer; explorer: Explorer; tags: AddrTags }) {
  if (b.evidence.length === 0) return <p className="text-stamp">Linked without an evidence path: this statement breaks invariant 4.</p>
  return (
    <div>
      <p className="font-semibold">
        Evidence path, {b.evidence.length} hop{b.evidence.length === 1 ? '' : 's'}
      </p>
      <ol className="mt-1 grid gap-1.5">
        {b.evidence.map((h, i) => (
          <li key={`${h.tx}-${i}`} className="grid grid-cols-[1.25rem_1fr] gap-1">
            <span className="font-mono text-ink-2">{i + 1}.</span>
            <span className="inline-flex flex-wrap items-center gap-1">
              <Addr a={h.from} explorer={explorer} tags={tags} />
              <IconArrow className="size-3.5 text-ink-2" label="to" />
              <Addr a={h.to} explorer={explorer} tags={tags} />
              <span className="text-ink-2">in</span>
              <Tx h={h.tx} explorer={explorer} />
              {h.jobId !== undefined && <span className="text-ink-2">(escrow job #{h.jobId})</span>}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function Reputation({ s, hubList, explorer }: { s: Statement; hubList: HubList | null; explorer: Explorer }) {
  const tags = tagsFor(s, hubList)
  const r = s.reputation
  const pct = (v: number | null) => (v === null ? 'n/a' : `${v}%`)
  const completed = r.entries.filter((e) => e.outcome === 'completed').length
  return (
    <Panel
      title="Reputation"
      note={
        <>
          ERC-8004 feedback counts only when its client paid that settled job (TRD 8). Raw: every entry weighs the same. Weighted: by buyer label (
          {Object.entries((s.config.feedbackWeights ?? {}) as Record<string, number>)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')}
          ), then the per-buyer cap.
          {r.agentIds.length > 0 && <> Agent IDs: {r.agentIds.join(', ')}.</>}
        </>
      }
    >
      <div className="grid gap-1 text-sm">
        <Leader label={<span className="font-semibold">Weighted score, shown as reputation</span>} value={pct(r.weightedScore)} valueClass="text-base font-semibold" />
        <Leader label="Raw outcome score" value={pct(r.rawScore)} />
        <Leader label="Entries completed" value={`${completed} of ${r.entries.length}`} />
        <Leader label="Ignored feedback" value={r.ignored} />
      </div>
      {r.entries.length === 0 ? (
        <p className="mt-3 text-sm text-ink-2">No counted feedback entries yet.</p>
      ) : (
        <details className="mt-3 text-sm">
          <summary className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">
            <IconChevron className="chev size-3.5" /> {r.entries.length} feedback entries
          </summary>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[30rem] text-xs">
              <thead className="text-left text-ink-2">
                <tr>
                  <th className="py-1 pr-3 font-normal">Job</th>
                  <th className="pr-3 font-normal">Client</th>
                  <th className="pr-3 font-normal">Outcome</th>
                  <th className="pr-3 font-normal">Label</th>
                  <th className="pr-3 text-right font-normal">Weight</th>
                  <th className="font-normal">Feedback tx</th>
                </tr>
              </thead>
              <tbody>
                {r.entries.map((e) => (
                  <tr key={e.jobId} className={`border-t border-rule/60 align-top ${e.overrideTx ? 'bg-tint' : ''}`}>
                    <td className="py-1 pr-3 font-mono">#{e.jobId}</td>
                    <td className="pr-3">
                      <Addr a={e.client} explorer={explorer} tags={{ hubs: tags.hubs }} />
                    </td>
                    <td className="pr-3">
                      {e.outcome}
                      {e.overrideTx && (
                        <span className="mt-0.5 flex flex-wrap items-center gap-1">
                          <Tag title="A governance verdict override replaced the escrow outcome. Funds never move (TRD 3.6).">governance override</Tag>
                          <Tx h={e.overrideTx} explorer={explorer} />
                        </span>
                      )}
                    </td>
                    <td className="pr-3">{e.label}</td>
                    <td className="fig pr-3">{e.weight}</td>
                    <td>
                      <Tx h={e.tx} explorer={explorer} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </Panel>
  )
}

/** The config and hub list the audit ran with (TRD 6.3, 6.5, 12.3): published with every statement. */
export function AuditInputs({ s, hubList, explorer }: { s: Statement; hubList: HubList | null; explorer: Explorer }) {
  return (
    <Panel title="Audit inputs" note="The thresholds and hub list this audit ran with, published inside the statement.">
      <div className="grid gap-4 text-sm">
        <div>
          <p className="text-ink-2">Thresholds (config)</p>
          <code className="mt-1 block break-all rounded-[2px] bg-counter/70 p-2 text-xs leading-5">{JSON.stringify(s.config)}</code>
        </div>
        <div>
          <p className="text-ink-2">Hub list</p>
          <code className="block break-all text-xs">{s.hubListHash}</code>
          {hubList ? (
            <ul className="mt-2 grid gap-1.5">
              {hubList.hubs.map((h: Hub) => (
                <li key={h.address} className="flex flex-wrap items-center gap-1.5">
                  <Addr a={h.address} explorer={explorer} />
                  <HubBadge hub={h} />
                  <span className="text-xs text-ink-2">{h.name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-ink-2">The hub list in this build doesn&apos;t hash to the statement&apos;s hubListHash, so hub types aren&apos;t shown.</p>
          )}
        </div>
      </div>
    </Panel>
  )
}
