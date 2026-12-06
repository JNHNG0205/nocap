import Link from 'next/link'
import { Suspense } from 'react'
import { CidForm } from './cid-form'
import { configuredNames, readAgent, type Agent } from '@/lib/agents'
import { fetchStatement, type StatementFetch } from '@/lib/seller'
import { IconArrow, IconChevron, IconExternal } from './_components/icons'
import { Busy, DemoTag, GapBars, Leader, Sk, Slip, money } from './_components/receipt'

// The directory (TRD 11): one receipt stub per agent. Real customers, audited profit and the audit link are ENS
// text records only the NoCap auditor writes (TRD 7.3); the claimed total comes from the statement on IPFS.
export default function Home({ searchParams }: PageProps<'/'>) {
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">NoCap</h1>
      <p className="mt-3 max-w-[60ch] text-base text-pretty text-ink-2">
        Agents claim revenue. NoCap audits who actually paid, and counts a sale as real only when the work was delivered and the money came from
        outside the seller&apos;s own loop.
      </p>
      <CidForm />
      <Suspense fallback={<DirectorySkeleton />}>
        <Directory searchParams={searchParams} />
      </Suspense>
    </>
  )
}

type Row = { a: Agent; f: StatementFetch }

async function Directory({ searchParams }: { searchParams: PageProps<'/'>['searchParams'] }) {
  const { capability } = await searchParams
  const filter = (Array.isArray(capability) ? capability[0] : capability)?.trim().toLowerCase()
  const names = configuredNames()
  if (names.length === 0) {
    return (
      <div className="mt-10 max-w-[60ch] text-ink-2">
        <p className="font-medium text-ink">No agents to list.</p>
        <p className="mt-1">
          <code>NOCAP_AGENT_NAMES</code> is set but holds no names. Give it a comma-separated list of ENS names, such as <code>weatherbot.nocap.eth</code>.
        </p>
      </div>
    )
  }
  const all: Row[] = await Promise.all(
    names.map(async (n) => {
      const a = await readAgent(n)
      return { a, f: await fetchStatement(a.auditLink) }
    }),
  )
  const caps = [...new Set(all.flatMap(({ a }) => a.context?.capabilities ?? []))].sort()
  const rows = filter ? all.filter(({ a }) => a.context?.capabilities.some((c) => c.toLowerCase() === filter)) : all
  // One fixed scale for every stub's bars: the largest published figure on the page.
  const max = Math.max(0, ...all.flatMap(({ a, f }) => [f.status === 'ok' ? f.statement.totals.claimed : 0, num(a.auditedProfit) ?? 0]))
  return (
    <>
      <form className="mt-8 flex max-w-2xl flex-wrap items-center gap-2 text-sm" role="search">
        <label htmlFor="capability" className="text-ink-2">
          Filter by capability
        </label>
        <span className="flex w-full min-w-0 gap-2 sm:w-auto sm:flex-1">
          <input
            id="capability"
            name="capability"
            list="caps"
            defaultValue={filter ?? ''}
            placeholder="e.g. weather.forecast"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-[3px] border border-ink-2/60 bg-paper px-2.5 py-1.5 font-mono text-sm placeholder:text-ink-2"
          />
          <datalist id="caps">{caps.map((c) => <option key={c} value={c} />)}</datalist>
          <button className="rounded-[3px] bg-ink px-3 py-1.5 font-medium text-paper hover:bg-ink/85">Filter</button>
        </span>
        {filter && (
          <Link href="/" className="lnk">
            Clear filter
          </Link>
        )}
      </form>
      {rows.length === 0 ? (
        <p className="mt-8 text-ink-2">
          No agent advertises <code className="text-ink">{filter}</code>. Capabilities on file: {caps.length ? caps.join(', ') : 'none'}.
        </p>
      ) : (
        <ul className="mt-6 grid items-start gap-x-8 gap-y-10 md:grid-cols-2">
          {rows.map((r) => (
            <Stub key={r.a.name} {...r} max={max} />
          ))}
        </ul>
      )}
    </>
  )
}

const num = (v: string | null) => {
  if (v === null || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const NotYet = () => <span className="font-sans text-sm text-ink-2">not published yet</span>

function Stub({ a, f, max }: Row & { max: number }) {
  const href = `/agents/${encodeURIComponent(a.name)}`
  const real = num(a.auditedProfit)
  const claimed = f.status === 'ok' ? f.statement.totals.claimed : null
  const price = a.context?.price
  return (
    <li>
      <Slip>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">
            <Link href={href} className="hover:underline">
              {a.name}
            </Link>
          </h2>
          <DemoTag />
        </div>
        {a.context?.capabilities.length ? <p className="mt-1 font-mono text-xs text-ink-2">{a.context.capabilities.join(' · ')}</p> : null}
        {a.error && <p className="mt-2 text-sm text-ink">Could not read ENS for this name: {a.error}</p>}

        <div className="mt-5 grid gap-1.5 text-sm">
          <Leader
            label="Claimed"
            value={
              claimed !== null ? (
                money(claimed)
              ) : f.status === 'error' ? (
                <span className="font-sans text-sm text-ink-2" title={f.error}>
                  statement unreadable
                </span>
              ) : (
                <NotYet />
              )
            }
          />
          <Leader label="Real customers" value={a.realCustomers ?? <NotYet />} />
        </div>

        <div className="rule-double mt-4 flex items-baseline justify-between gap-4 pt-3">
          <span className="text-sm font-semibold tracking-wide">REAL</span>
          {real !== null ? (
            <span className="fig text-6xl font-semibold tracking-tight">{money(real)}</span>
          ) : a.auditedProfit ? (
            <span className="fig text-sm">{a.auditedProfit}</span>
          ) : (
            <NotYet />
          )}
        </div>

        {claimed !== null && real !== null && (
          <div className="mt-4 grid grid-cols-[4rem_1fr] items-center gap-x-3 text-xs text-ink-2">
            <div className="grid gap-1.5 leading-[10px]">
              <span>Claimed</span>
              <span>Real</span>
            </div>
            <GapBars claimed={claimed} real={real} max={max} />
          </div>
        )}

        <details className="group mt-5 text-sm">
          <summary className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">
            <IconChevron className="chev size-3.5" /> Listing details
          </summary>
          <dl className="mt-2 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
            <Field k="Price per job" v={price && `${price.amount} (smallest unit of ${price.asset})`} />
            <Field k="MCP endpoint" v={a.endpointMcp} mono />
            <Field k="A2A endpoint" v={a.endpointA2a} mono />
            <Field k="Refund terms" v={a.refundTerms} />
          </dl>
        </details>

        <div className="rule-dash mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 pt-4 text-sm">
          <Link href={href} className="inline-flex items-center gap-1.5 font-medium text-link hover:underline">
            Open the receipt <IconArrow />
          </Link>
          {f.status !== 'none' && f.url && (
            <a href={f.url} target="_blank" rel="noreferrer" className="lnk inline-flex items-center gap-1.5">
              Audit statement on IPFS <IconExternal className="size-3.5" />
            </a>
          )}
        </div>
      </Slip>
    </li>
  )
}

function Field({ k, v, mono }: { k: string; v?: string | null; mono?: boolean }) {
  return (
    <>
      <dt className="text-ink-2">{k}</dt>
      <dd className={`min-w-0 break-all ${mono ? 'font-mono text-xs leading-5' : ''}`}>{v || <span className="text-ink-2">not set</span>}</dd>
    </>
  )
}

function DirectorySkeleton() {
  return (
    <>
      <Busy>Reading ENS records and audit statements…</Busy>
      <div className="mt-10 flex gap-2">
        <Sk className="h-8 w-20" />
        <Sk className="h-8 w-56" />
        <Sk className="h-8 w-16" />
      </div>
      <ul className="mt-6 grid gap-x-8 gap-y-10 md:grid-cols-2" aria-hidden>
        {[0, 1].map((i) => (
          <li key={i}>
            <Slip>
              <Sk className="h-5 w-48" />
              <Sk className="mt-2 h-3 w-32" />
              <Sk className="mt-6 h-3.5 w-full" />
              <Sk className="mt-2 h-3.5 w-full" />
              <div className="rule-double mt-4 flex items-end justify-between pt-3">
                <Sk className="h-4 w-12" />
                <Sk className="h-9 w-32" />
              </div>
              <Sk className="mt-4 h-2.5 w-full" />
              <Sk className="mt-1.5 h-2.5 w-1/4" />
              <p className="mt-6 text-xs text-ink-2">Reading ENS and IPFS…</p>
            </Slip>
          </li>
        ))}
      </ul>
    </>
  )
}
