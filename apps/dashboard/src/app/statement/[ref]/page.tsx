import Link from 'next/link'
import { Suspense } from 'react'
import { addressUrl, txUrl } from '@/lib/explorer'
import { loadStatement } from '@/lib/statement'
import type { Statement, StatementBuyer } from '@nocap/shared/statement'

export default function StatementPage({ params }: PageProps<'/statement/[ref]'>) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10">
      <Link href="/" className="text-sm text-zinc-500 underline">← agent directory</Link>
      <Suspense fallback={<p className="mt-8 text-sm text-zinc-500">Reading ENS and IPFS…</p>}>
        <Body params={params} />
      </Suspense>
    </main>
  )
}

async function Body({ params }: { params: PageProps<'/statement/[ref]'>['params'] }) {
  const { ref } = await params
  let loaded
  try {
    loaded = await loadStatement(decodeURIComponent(ref))
  } catch (e) {
    return <p className="mt-8 text-sm text-red-600">Could not load statement: {(e as Error).message}</p>
  }
  const { statement: s, cid, hashOk, ensName } = loaded
  return (
    <>
      <h1 className="mt-4 text-2xl font-semibold">Revenue statement{ensName ? `: ${ensName}` : ''}</h1>
      <p className="mt-1 break-all text-sm text-zinc-500">
        Chain {s.chainId} · blocks {s.period.fromBlock}–{s.period.toBlock} · auditor {s.auditorVersion} · CID {cid}
      </p>
      <p className={`mt-2 text-sm ${hashOk ? 'text-green-700' : 'text-red-600'}`}>
        {hashOk ? 'Hash verified: the content matches statementHash ' : 'HASH MISMATCH: content does not match statementHash '}
        <code className="break-all">{s.statementHash}</code>
      </p>
      <Totals s={s} />
      <Buyers s={s} />
      <Reputation s={s} />
      <Rerun s={s} cid={cid} />
    </>
  )
}

const money = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 })

function Totals({ s }: { s: Statement }) {
  const t = s.totals
  const rows: [string, number, string][] = [
    ['Claimed', t.claimed, 'Completed revenue as the seller would advertise it'],
    ['− Refunded', t.refunded, 'Money returned to buyers'],
    ['− Self-paid', t.selfPaid, 'Buyer funded by the seller group (rule 1)'],
    ['− Swapped', t.swapped, 'Buyer funded through a swap path (rule 2)'],
    ['− Unverified', t.unverified, 'Not provably independent, or over the per-buyer cap'],
    ['− Pending', t.pending, 'Funded, not yet settled'],
  ]
  return (
    <section className="mt-6">
      <div className="flex items-baseline gap-6">
        <div><div className="text-xs text-zinc-500">Claimed</div><div className="text-3xl line-through decoration-zinc-400">{money(t.claimed)}</div></div>
        <div><div className="text-xs text-zinc-500">Real revenue</div><div className="text-3xl font-semibold">{money(t.real)}</div></div>
        <div><div className="text-xs text-zinc-500">Independent buyers</div><div className="text-3xl">{s.independentBuyers}</div></div>
        <div><div className="text-xs text-zinc-500">Net inflow (TRD 6.6)</div><div className="text-3xl">{money(s.netInflow)}</div></div>
      </div>
      <dl className="mt-4 grid grid-cols-[8rem_6rem_1fr] gap-x-4 gap-y-1 text-sm">
        {rows.map(([k, v, d]) => (
          <div key={k} className="contents"><dt>{k}</dt><dd className="text-right tabular-nums">{money(v)}</dd><dd className="text-zinc-500">{d}</dd></div>
        ))}
      </dl>
    </section>
  )
}

function TxLink({ chainId, hash }: { chainId: number; hash: string }) {
  const u = txUrl(chainId, hash)
  const short = `${hash.slice(0, 10)}…${hash.slice(-6)}`
  return u ? <a className="font-mono underline" href={u}>{short}</a> : <span className="font-mono">{short}</span>
}

function Addr({ chainId, a }: { chainId: number; a: string }) {
  const u = addressUrl(chainId, a)
  const short = `${a.slice(0, 8)}…${a.slice(-4)}`
  return u ? <a className="font-mono underline" href={u}>{short}</a> : <span className="font-mono">{short}</span>
}

const LABEL_STYLE = { linked: 'bg-red-100 text-red-900', unknown: 'bg-zinc-200 text-zinc-800', independent: 'bg-green-100 text-green-900' }

function Buyers({ s }: { s: Statement }) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">Buyers</h2>
      <p className="text-sm text-zinc-500">Each line opens the jobs behind it and, for a linked buyer, the evidence path of transactions (TRD 6.5).</p>
      <ul className="mt-3 grid gap-2">
        {s.buyers.map((b) => <Buyer key={b.address} b={b} chainId={s.chainId} />)}
      </ul>
    </section>
  )
}

function Buyer({ b, chainId }: { b: StatementBuyer; chainId: number }) {
  return (
    <li className="rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
      <details>
        <summary className="flex cursor-pointer flex-wrap items-center gap-3">
          <Addr chainId={chainId} a={b.address} />
          <span className={`rounded px-2 py-0.5 text-xs ${LABEL_STYLE[b.label]}`}>{b.label}{b.linkType ? ` (${b.linkType})` : ''}</span>
          <span className="text-zinc-500">rule {b.rule}</span>
          <span className="ml-auto tabular-nums">paid {money(b.amount)}{b.counted !== undefined && ` · counted ${money(b.counted)}`}</span>
          {!!b.unconfirmed && <span className="text-xs text-amber-700">{b.unconfirmed} unconfirmed</span>}
        </summary>
        <h3 className="mt-3 text-xs uppercase text-zinc-500">Jobs</h3>
        <ul className="mt-1 grid gap-1">
          {b.jobs.map((j) => (
            <li key={j.jobId} className="flex flex-wrap gap-3">
              <span>#{j.jobId}</span><span>{j.state}</span><span className="tabular-nums">{money(j.amount)}</span>
              <span>fund <TxLink chainId={chainId} hash={j.fundTx} /></span>
              {j.settleTx && <span>settle <TxLink chainId={chainId} hash={j.settleTx} /></span>}
            </li>
          ))}
        </ul>
        <h3 className="mt-3 text-xs uppercase text-zinc-500">Evidence path</h3>
        {b.evidence.length === 0 ? (
          <p className="mt-1 text-zinc-500">No path stored{b.label === 'linked' ? ' (a linked label must have one: report this)' : ': nothing links this buyer to the seller'}.</p>
        ) : (
          <ol className="mt-1 grid gap-1">
            {b.evidence.map((h, i) => (
              <li key={i} className="flex flex-wrap gap-2">
                <Addr chainId={chainId} a={h.from} /> → <Addr chainId={chainId} a={h.to} />
                <TxLink chainId={chainId} hash={h.tx} />{h.jobId !== undefined && <span className="text-zinc-500">(job #{h.jobId})</span>}
              </li>
            ))}
          </ol>
        )}
      </details>
    </li>
  )
}

function Reputation({ s }: { s: Statement }) {
  const r = s.reputation
  const fmt = (n: number | null) => (n === null ? 'n/a' : `${n}%`)
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">Reputation: raw vs weighted</h2>
      <div className="mt-2 flex gap-8">
        <div><div className="text-xs text-zinc-500">Raw (every outcome equal)</div><div className="text-2xl">{fmt(r.rawScore)}</div></div>
        <div><div className="text-xs text-zinc-500">Weighted by buyer label</div><div className="text-2xl font-semibold">{fmt(r.weightedScore)}</div></div>
        <div><div className="text-xs text-zinc-500">Ignored (no paid job)</div><div className="text-2xl">{r.ignored}</div></div>
      </div>
      {r.entries.length > 0 && (
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-xs text-zinc-500"><tr><th>Job</th><th>Client</th><th>Outcome</th><th>Label</th><th>Weight</th><th>Feedback tx</th></tr></thead>
          <tbody>
            {r.entries.map((e) => (
              <tr key={`${e.jobId}-${e.tx}`}>
                <td>#{e.jobId}</td><td><Addr chainId={s.chainId} a={e.client} /></td><td>{e.outcome}{e.overrideTx && ' (governance override)'}</td>
                <td>{e.label}</td><td className="tabular-nums">{e.weight}</td><td><TxLink chainId={s.chainId} hash={e.tx} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

// TRD 6.8 asks for a re-run button. Re-running needs the auditor's chain data and keys, which a public page must not hold,
// so this shows the exact command and the hash to compare against until the auditor exposes an endpoint.
function Rerun({ s, cid }: { s: Statement; cid: string }) {
  return (
    <section className="mt-8 text-sm">
      <h2 className="text-lg font-semibold">Re-run</h2>
      <p className="text-zinc-500">The same chain data, lists, config and auditor version reproduce this statement byte for byte. Fetch it from IPFS ({cid}) and run:</p>
      <pre className="mt-2 overflow-x-auto rounded bg-zinc-100 p-3 dark:bg-zinc-900">pnpm --filter @nocap/auditor rerun statement.json   # expect statementHash {s.statementHash}</pre>
    </section>
  )
}
