// Layout pieces shared by the seller page and the statement-by-CID page: the receipt column beside its evidence,
// plus the empty, error and loading slips shaped like the receipt they stand in for.
import Link from 'next/link'
import { IconBack } from './icons'
import { Busy, Panel, Sk, Slip } from './receipt'

export function BackLink() {
  return (
    <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
      <IconBack className="size-3.5" /> Agent directory
    </Link>
  )
}

/** Receipt column left, everything that backs it up on the right; stacked on small screens. */
export function Grid({ receipt, side }: { receipt: React.ReactNode; side: React.ReactNode }) {
  return (
    <div className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,34rem)_minmax(0,1fr)] lg:gap-10">
      <div className="min-w-0">{receipt}</div>
      <div className="grid min-w-0 gap-6">{side}</div>
    </div>
  )
}

export function NoReceipt({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Slip>
      <p className="text-center text-base font-semibold">{title}</p>
      <div className="rule-dash mt-4 pt-4 text-sm leading-6 text-ink-2">{children}</div>
    </Slip>
  )
}

export function ReceiptSkeleton() {
  return (
    <Slip>
      <div aria-hidden>
        <Sk className="mx-auto h-5 w-44" />
        <Sk className="mx-auto mt-2 h-3 w-64" />
        <Sk className="mx-auto mt-1.5 h-3 w-40" />
        <div className="rule-dash mt-4 grid gap-3 pt-4">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex justify-between gap-6">
              <Sk className="h-3.5 w-32" />
              <Sk className="h-3.5 w-16" />
            </div>
          ))}
        </div>
        <div className="rule-double mt-5 flex items-end justify-between pt-3">
          <Sk className="h-4 w-12" />
          <Sk className="h-12 w-40" />
        </div>
        <Sk className="mt-4 h-2.5 w-full" />
        <Sk className="mt-1.5 h-2.5 w-1/5" />
      </div>
      <p className="mt-6 text-center text-xs text-ink-2">Printing the receipt from IPFS…</p>
    </Slip>
  )
}

function PanelSkeleton({ title, rows = 3 }: { title: string; rows?: number }) {
  return (
    <Panel title={title}>
      <div aria-hidden className="grid gap-2.5">
        {Array.from({ length: rows }, (_, i) => (
          <Sk key={i} className={`h-3.5 ${i % 2 ? 'w-2/3' : 'w-full'}`} />
        ))}
      </div>
    </Panel>
  )
}

export function GridSkeleton({ jobs = true }: { jobs?: boolean }) {
  return (
    <>
      <Busy>Reading the statement from IPFS and the escrow from Sepolia…</Busy>
      <Grid
        receipt={<ReceiptSkeleton />}
        side={
          <>
            {jobs && <PanelSkeleton title="Escrow jobs" rows={4} />}
            <PanelSkeleton title="Reputation" />
            <PanelSkeleton title="Verification" rows={5} />
          </>
        }
      />
    </>
  )
}
