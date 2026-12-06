import { formatUnits } from 'viem'
import { JobState, RefundReason } from '@nocap/shared/escrow'
import type { SellerJobs } from '@/lib/seller'
import { Addr, Tx, type Explorer } from './bits'

const REFUND: Record<RefundReason, string> = {
  [RefundReason.Expiry]: 'expiry',
  [RefundReason.NoConfirmation]: 'no confirmation',
  [RefundReason.EvaluationTimeout]: 'evaluation timeout',
}

/** Rejected and refunded jobs go back to the buyer: the only states printed in stamp red. */
const RETURNED = new Set([JobState.Rejected, JobState.Refunded])

/**
 * TRD 11: job list per seller with state and explorer links. State from `jobs(id)`, tx hashes from the events.
 * One job per row: id, state and amount on the first line, buyer and the four tx links under it.
 */
export function JobsTable({ data, explorer, escrow }: { data: SellerJobs; explorer: Explorer; escrow: string }) {
  return (
    <>
      <p className="text-sm text-ink-2">
        Read live from the Sepolia escrow <Addr a={escrow} explorer={explorer} />, blocks{' '}
        <span className="font-mono">
          {String(data.fromBlock)}–{String(data.toBlock)}
        </span>
        .
      </p>
      {data.jobs.length === 0 ? (
        <p className="mt-3 text-sm">No escrow jobs for this seller yet. Jobs appear here as soon as a buyer funds one.</p>
      ) : (
        <ol className="mt-3 grid text-sm">
          {data.jobs.map((j) => (
            <li key={String(j.jobId)} className="border-t border-rule/70 py-2.5 first:border-t-0 first:pt-0">
              <div className="leader">
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="font-mono font-semibold">#{String(j.jobId)}</span>
                  <span className={RETURNED.has(j.state) ? 'text-stamp' : ''}>
                    {JobState[j.state]}
                    {j.refundReason !== undefined && <> ({REFUND[j.refundReason]})</>}
                  </span>
                </span>
                <span className="dots" aria-hidden />
                <span className="fig">
                  {formatUnits(j.amount, data.decimals)} <span className="font-sans text-xs text-ink-2">{data.symbol}</span>
                </span>
              </div>
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
                <dt className="text-ink-2">Buyer</dt>
                <dd>
                  <Addr a={j.buyer} explorer={explorer} />
                </dd>
                <dt className="text-ink-2">Funded</dt>
                <dd>
                  <Tx h={j.fundTx} explorer={explorer} />
                </dd>
                <dt className="text-ink-2">Submitted</dt>
                <dd>
                  <Tx h={j.submitTx} explorer={explorer} />
                </dd>
                <dt className="text-ink-2">Evaluation</dt>
                <dd>
                  <Tx h={j.evalTx} explorer={explorer} />
                </dd>
                <dt className="text-ink-2">Settled</dt>
                <dd>
                  <Tx h={j.settleTx} explorer={explorer} />
                </dd>
              </dl>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}
