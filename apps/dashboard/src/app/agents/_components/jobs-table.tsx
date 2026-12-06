import { formatUnits } from 'viem'
import { JobState, RefundReason } from '@nocap/shared/escrow'
import type { SellerJobs } from '@/lib/seller'
import { Addr, Tx, type Explorer } from './bits'

const REFUND: Record<RefundReason, string> = {
  [RefundReason.Expiry]: 'expiry',
  [RefundReason.NoConfirmation]: 'no confirmation',
  [RefundReason.EvaluationTimeout]: 'evaluation timeout',
}

/** TRD 11: job list per seller with state and explorer links. State from `jobs(id)`, tx hashes from the events. */
export function JobsTable({ data, explorer, escrow }: { data: SellerJobs; explorer: Explorer; escrow: string }) {
  return (
    <>
      <p className="text-sm text-zinc-500">
        Read live from the Sepolia escrow <Addr a={escrow} explorer={explorer} />, blocks {String(data.fromBlock)}–{String(data.toBlock)}.
      </p>
      {data.jobs.length === 0 ? (
        <p className="mt-3 text-sm">No escrow jobs for this seller yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-zinc-500">
              <tr>
                <th className="py-1 pr-4 font-normal">Job</th>
                <th className="pr-4 font-normal">Buyer</th>
                <th className="pr-4 font-normal">Amount</th>
                <th className="pr-4 font-normal">State</th>
                <th className="pr-4 font-normal">Funded</th>
                <th className="pr-4 font-normal">Submitted</th>
                <th className="pr-4 font-normal">Evaluation requested</th>
                <th className="font-normal">Settled</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
              {data.jobs.map((j) => (
                <tr key={String(j.jobId)}>
                  <td className="py-1 pr-4">#{String(j.jobId)}</td>
                  <td className="pr-4"><Addr a={j.buyer} explorer={explorer} /></td>
                  <td className="pr-4 tabular-nums">{formatUnits(j.amount, data.decimals)} {data.symbol}</td>
                  <td className="pr-4">
                    {JobState[j.state]}
                    {j.refundReason !== undefined && <span className="text-zinc-500"> ({REFUND[j.refundReason]})</span>}
                  </td>
                  <td className="pr-4"><Tx h={j.fundTx} explorer={explorer} /></td>
                  <td className="pr-4"><Tx h={j.submitTx} explorer={explorer} /></td>
                  <td className="pr-4"><Tx h={j.evalTx} explorer={explorer} /></td>
                  <td><Tx h={j.settleTx} explorer={explorer} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
