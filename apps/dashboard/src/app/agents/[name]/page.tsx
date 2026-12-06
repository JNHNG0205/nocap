import { Suspense } from 'react'
import { isAddress, type Address } from 'viem'
import { CHAIN_ID, ESCROW, EXPLORER, HUB_LIST, SEED_LIST, fetchStatement, readSeller, readSellerJobs, type Seller, type SellerJobs } from '@/lib/seller'
import { hashJson, matchingHubList, verifyStatement } from '@/lib/statement'
import { Busy, DemoTag, Panel, Sk } from '../../_components/receipt'
import { BackLink, Grid, GridSkeleton, NoReceipt } from '../../_components/receipt-layout'
import { Addr } from '../_components/bits'
import { JobsTable } from '../_components/jobs-table'
import { AuditInputs, Receipt, Reputation } from '../_components/statement-view'
import { VerifyPanel } from '../_components/verify-panel'

// One seller (TRD 11): the published revenue statement printed as a receipt, with the live escrow jobs,
// reputation view and the checks behind it beside it. Reached by ENS name; a bare address works too (jobs only).
export default function SellerPage({ params }: PageProps<'/agents/[name]'>) {
  return (
    <>
      <BackLink />
      <Suspense fallback={<SellerSkeleton />}>{params.then(({ name }) => <SellerDetail param={safeDecode(name)} />)}</Suspense>
    </>
  )
}

const safeDecode = (v: string) => {
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}

type JobsResult = { data: SellerJobs } | { error: string }

async function SellerDetail({ param }: { param: string }) {
  const seller = await readSeller(param)
  // Start the escrow read now so it runs alongside the statement fetch; it streams into its own panel.
  const jobs: Promise<JobsResult> | null = seller.address
    ? readSellerJobs(seller.address).then(
        (data) => ({ data }),
        (e: Error) => ({ error: e.message.split('\n')[0] }),
      )
    : null
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="min-w-0 break-all text-3xl font-semibold tracking-tight">{seller.name ?? seller.address}</h1>
        {/* TRD 12.3: every team-run agent is a labelled demo actor. */}
        <DemoTag />
      </div>
      <p className="mt-2 text-sm text-ink-2">
        {seller.error ? (
          <span className="text-ink">Could not read ENS for this name: {seller.error}</span>
        ) : seller.address ? (
          <>
            Address <Addr a={seller.address} explorer={EXPLORER} />
            {seller.name ? ', from its ENS addr record on Sepolia.' : '. No ENS name given, so there are no audit records to read.'}
          </>
        ) : (
          <>{seller.name} has no addr record on Sepolia ENS, so there is no seller address to read jobs for.</>
        )}
      </p>

      <Suspense fallback={<GridSkeleton />}>
        <StatementGrid seller={seller} jobs={jobs} />
      </Suspense>
    </>
  )
}

function JobsPanel({ jobs }: { jobs: Promise<JobsResult> | null }) {
  return (
    <Panel title="Escrow jobs">
      {jobs ? (
        <Suspense fallback={<JobsSkeleton />}>
          <Jobs jobs={jobs} />
        </Suspense>
      ) : (
        <p className="text-sm text-ink-2">No seller address, so there are no escrow jobs to read.</p>
      )}
    </Panel>
  )
}

async function Jobs({ jobs }: { jobs: Promise<JobsResult> }) {
  const r = await jobs
  if ('error' in r) return <p className="text-sm">Could not read the Sepolia escrow: {r.error}. Reload to try again.</p>
  return <JobsTable data={r.data} explorer={EXPLORER} escrow={ESCROW} />
}

async function StatementGrid({ seller, jobs }: { seller: Seller; jobs: Promise<JobsResult> | null }) {
  const side = <JobsPanel jobs={jobs} />
  if (!seller.name) {
    return (
      <Grid
        receipt={
          <NoReceipt title="No receipt for a bare address">
            Statements are found through the seller&apos;s ENS <code>audit-link</code> record. Open this seller by its ENS name to see its receipt.
          </NoReceipt>
        }
        side={side}
      />
    )
  }
  const f = await fetchStatement(seller.records.auditLink)
  if (f.status === 'none') {
    return (
      <Grid
        receipt={
          <NoReceipt title="No receipt printed yet">
            <code>audit-link</code> on {seller.name} is empty. Only the NoCap auditor writes it, together with <code>real-customers</code> and{' '}
            <code>audited-profit</code>, when it publishes a signed statement to IPFS (TRD 6.7, 7.3). Until then there are no audited numbers; the escrow jobs
            beside this are the raw record.
          </NoReceipt>
        }
        side={side}
      />
    )
  }
  if (f.status === 'error') {
    return (
      <Grid
        receipt={
          <NoReceipt title="The statement could not be read">
            {f.cid ? (
              <>
                The <code>audit-link</code> points to <code className="break-all">{f.cid}</code>, but loading it failed: {f.error}.
              </>
            ) : (
              <>Loading the statement failed: {f.error}.</>
            )}{' '}
            {f.url && (
              <a className="lnk" href={f.url} target="_blank" rel="noreferrer">
                Try the gateway link directly
              </a>
            )}
          </NoReceipt>
        }
        side={side}
      />
    )
  }
  const s = f.statement
  const v = await verifyStatement(s)
  const hubList = matchingHubList(s, HUB_LIST)
  const auditor = process.env.NOCAP_AUDITOR_ADDRESS
  const explorer = s.chainId === CHAIN_ID ? EXPLORER : null
  return (
    <Grid
      receipt={
        <Receipt
          s={s}
          hubList={hubList}
          explorer={explorer}
          source={
            <>
              From <code>audit-link</code> <span className="break-all font-mono">{seller.records.auditLink}</span>, generated {s.generatedAt}
            </>
          }
        />
      }
      side={
        <>
          {side}
          <Reputation s={s} hubList={hubList} explorer={explorer} />
          <VerifyPanel
            s={s}
            v={v}
            source={{ cid: f.cid, url: f.url, cidMatches: f.cidMatches }}
            ens={{ name: seller.name, address: seller.address, realCustomers: seller.records.realCustomers, auditedProfit: seller.records.auditedProfit }}
            expectedAuditor={auditor && isAddress(auditor) ? (auditor as Address) : null}
            hubListMatches={hubList !== null}
            seedListMatches={hashJson(SEED_LIST) === s.seedListHash}
          />
          <AuditInputs s={s} hubList={hubList} explorer={explorer} />
        </>
      }
    />
  )
}

function JobsSkeleton() {
  return (
    <div aria-hidden className="grid gap-4">
      <Sk className="h-3 w-3/4" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="grid gap-1.5">
          <div className="flex justify-between">
            <Sk className="h-3.5 w-28" />
            <Sk className="h-3.5 w-14" />
          </div>
          <Sk className="h-3 w-2/3" />
        </div>
      ))}
    </div>
  )
}

function SellerSkeleton() {
  return (
    <>
      <Busy>Reading ENS…</Busy>
      <div aria-hidden className="mt-4">
        <Sk className="h-9 w-72 max-w-full" />
        <Sk className="mt-3 h-3.5 w-96 max-w-full" />
      </div>
      <GridSkeleton />
    </>
  )
}
