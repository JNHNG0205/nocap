import Link from 'next/link'
import { Suspense } from 'react'
import { CidForm } from './cid-form'
import { configuredNames, readAgent, type Agent } from '@/lib/agents'

export default function Home({ searchParams }: PageProps<'/'>) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10">
      <h1 className="text-2xl font-semibold">NoCap agent directory</h1>
      <p className="mt-1 text-sm text-zinc-500">
        Read live from ENS on Sepolia. <code>real-customers</code>, <code>audited-profit</code> and <code>audit-link</code> are written by the NoCap auditor only; an empty value means no statement has been published.
      </p>
      <p className="mt-2 text-sm"><Link href="/governance" className="underline">Governance: requests, time-locks, evaluators, slashes →</Link></p>
      <CidForm />
      <Suspense fallback={<p className="mt-8 text-sm text-zinc-500">Reading ENS…</p>}>
        <Directory searchParams={searchParams} />
      </Suspense>
    </main>
  )
}

async function Directory({ searchParams }: { searchParams: PageProps<'/'>['searchParams'] }) {
  const { capability } = await searchParams
  const filter = (Array.isArray(capability) ? capability[0] : capability)?.trim().toLowerCase()
  const names = configuredNames()
  if (names.length === 0) {
    return <p className="mt-8 text-sm">No agents configured. Set <code>NOCAP_AGENT_NAMES</code> to a comma-separated list of ENS names.</p>
  }
  const all = await Promise.all(names.map(readAgent))
  const caps = [...new Set(all.flatMap((a) => a.context?.capabilities ?? []))].sort()
  const agents = filter ? all.filter((a) => a.context?.capabilities.some((c) => c.toLowerCase() === filter)) : all
  return (
    <>
      <form className="mt-6 flex items-center gap-2 text-sm">
        <label htmlFor="capability">Capability</label>
        <input id="capability" name="capability" list="caps" defaultValue={filter ?? ''} placeholder="e.g. weather.forecast" className="rounded border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700" />
        <datalist id="caps">{caps.map((c) => <option key={c} value={c} />)}</datalist>
        <button className="rounded bg-zinc-900 px-3 py-1 text-white dark:bg-zinc-100 dark:text-black">Filter</button>
        {filter && <Link href="/" className="text-zinc-500 underline">clear</Link>}
      </form>
      {agents.length === 0 ? (
        <p className="mt-8 text-sm">No agent advertises “{filter}”.</p>
      ) : (
        <ul className="mt-6 grid gap-4">{agents.map((a) => <AgentCard key={a.name} a={a} />)}</ul>
      )}
    </>
  )
}

function AgentCard({ a }: { a: Agent }) {
  const price = a.context?.price
  return (
    <li className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-mono text-lg"><Link href={`/agents/${encodeURIComponent(a.name)}`} className="underline">{a.name}</Link></h2>
        {/* TRD 12.3: every team-run agent is a labelled demo actor. */}
        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">Demo actor (team-run)</span>
      </div>
      {a.error && <p className="mt-2 text-sm text-red-600">Could not read ENS: {a.error}</p>}
      {!a.error && !a.context && <p className="mt-2 text-sm text-zinc-500">No valid <code>agent-context</code> record.</p>}
      <dl className="mt-3 grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
        <Row k="Capabilities" v={a.context?.capabilities.join(', ')} />
        <Row k="Price per job" v={price && `${price.amount} (smallest unit of ${price.asset})`} />
        <Row k="MCP endpoint" v={a.endpointMcp} />
        <Row k="A2A endpoint" v={a.endpointA2a} />
        <Row k="Refund terms" v={a.refundTerms} />
        <Row k="Real customers" v={a.realCustomers} />
        <Row k="Audited profit" v={a.auditedProfit} />
        <Row k="Audit statement" v={a.auditLink && <a className="underline" href={`https://ipfs.io/ipfs/${a.auditLink.replace(/^ipfs:\/\//, '')}`}>{a.auditLink}</a>} />
      </dl>
    </li>
  )
}

function Row({ k, v }: { k: string; v?: React.ReactNode }) {
  return (
    <>
      <dt className="text-zinc-500">{k}</dt>
      <dd className="break-all">{v || <span className="text-zinc-400">not set</span>}</dd>
    </>
  )
}
