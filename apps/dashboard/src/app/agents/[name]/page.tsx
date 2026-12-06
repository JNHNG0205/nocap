import Link from 'next/link'
import { Suspense } from 'react'
import { isAddress, type Address } from 'viem'
import { CHAIN_ID, ESCROW, EXPLORER, HUB_LIST, SEED_LIST, fetchStatement, readSeller, readSellerJobs, type Seller } from '@/lib/seller'
import { hashJson, matchingHubList, verifyStatement } from '@/lib/statement'
import { Addr, Badge } from '../_components/bits'
import { JobsTable } from '../_components/jobs-table'
import { StatementView } from '../_components/statement-view'
import { VerifyPanel } from '../_components/verify-panel'

// One seller (TRD 11): live job list, the published revenue statement with its reputation view, and the
// checks behind it. Reached from the directory by ENS name; a bare address works too (job list only).
export default function SellerPage({ params }: PageProps<'/agents/[name]'>) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10">
      <Link href="/" className="text-sm text-zinc-500 underline">← Agent directory</Link>
      <Suspense fallback={<p className="mt-6 text-sm text-zinc-500">Reading ENS…</p>}>
        {params.then(({ name }) => <SellerDetail param={safeDecode(name)} />)}
      </Suspense>
    </main>
  )
}

const safeDecode = (v: string) => {
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}

async function SellerDetail({ param }: { param: string }) {
  const seller = await readSeller(param)
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <h1 className="font-mono text-2xl font-semibold">{seller.name ?? seller.address}</h1>
        {/* TRD 12.3: every team-run agent is a labelled demo actor. */}
        <Badge tone="amber">Demo actor (team-run)</Badge>
      </div>
      <p className="mt-1 text-sm text-zinc-500">
        {seller.error ? (
          <span className="text-red-600">Could not read ENS: {seller.error}</span>
        ) : seller.address ? (
          <>Address <Addr a={seller.address} explorer={EXPLORER} />{seller.name ? ', from its ENS addr record on Sepolia.' : ' (no ENS name given, so no audit records to read).'}</>
        ) : (
          <>{seller.name} has no addr record on Sepolia ENS, so there is no seller address to read jobs for.</>
        )}
      </p>

      <h2 className="mt-8 text-lg font-semibold">Escrow jobs</h2>
      {seller.address ? (
        <Suspense fallback={<p className="mt-2 text-sm text-zinc-500">Reading the escrow…</p>}>
          <Jobs address={seller.address} />
        </Suspense>
      ) : (
        <p className="mt-2 text-sm text-zinc-500">No seller address.</p>
      )}

      <h2 className="mt-10 text-lg font-semibold">Revenue statement</h2>
      <Suspense fallback={<p className="mt-2 text-sm text-zinc-500">Reading audit-link and IPFS…</p>}>
        <Statement seller={seller} />
      </Suspense>
    </>
  )
}

async function Jobs({ address }: { address: Address }) {
  const r = await readSellerJobs(address).then(
    (data) => ({ data }),
    (e: Error) => ({ error: e.message.split('\n')[0] }),
  )
  if ('error' in r) return <p className="mt-2 text-sm text-red-600">Could not read the escrow: {r.error}</p>
  return <JobsTable data={r.data} explorer={EXPLORER} escrow={ESCROW} />
}

async function Statement({ seller }: { seller: Seller }) {
  if (!seller.name) return <p className="mt-2 text-sm text-zinc-500">Statements are found through the seller&apos;s ENS <code>audit-link</code> record; open this seller by its ENS name.</p>
  const f = await fetchStatement(seller.records.auditLink)
  if (f.status === 'none') {
    return (
      <div className="mt-2 rounded-lg border border-dashed border-zinc-300 p-4 text-sm dark:border-zinc-700">
        <p className="font-medium">No statement published yet.</p>
        <p className="mt-1 text-zinc-500">
          <code>audit-link</code> on {seller.name} is empty. Only the NoCap auditor can write it, together with <code>real-customers</code> and <code>audited-profit</code>, when it
          publishes a signed statement to IPFS (TRD 6.7, 7.3). Until then there are no audited numbers to show; the job list above is the raw escrow record.
        </p>
      </div>
    )
  }
  if (f.status === 'error') {
    return (
      <p className="mt-2 text-sm text-red-600">
        Could not load the statement{f.cid ? <> <code>{f.cid}</code></> : null}: {f.error}
        {f.url && <> (<a className="underline" href={f.url}>gateway link</a>)</>}
      </p>
    )
  }
  const s = f.statement
  const v = await verifyStatement(s)
  const hubList = matchingHubList(s, HUB_LIST)
  const auditor = process.env.NOCAP_AUDITOR_ADDRESS
  const explorer = s.chainId === CHAIN_ID ? EXPLORER : null
  return (
    <div className="mt-2 grid gap-6">
      <p className="text-sm text-zinc-500">
        From <code>audit-link</code> = <code>{seller.records.auditLink}</code>, generated {s.generatedAt}.
      </p>
      <StatementView s={s} hubList={hubList} explorer={explorer} />
      <VerifyPanel
        s={s}
        v={v}
        source={{ cid: f.cid, url: f.url, cidMatches: f.cidMatches }}
        ens={{ name: seller.name, address: seller.address, realCustomers: seller.records.realCustomers, auditedProfit: seller.records.auditedProfit }}
        expectedAuditor={auditor && isAddress(auditor) ? auditor : null}
        hubListMatches={hubList !== null}
        seedListMatches={hashJson(SEED_LIST) === s.seedListHash}
      />
    </div>
  )
}
