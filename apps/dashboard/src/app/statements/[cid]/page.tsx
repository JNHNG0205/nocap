import Link from 'next/link'
import { Suspense } from 'react'
import { isAddress } from 'viem'
import { CHAIN_ID, EXPLORER, HUB_LIST, SEED_LIST, fetchStatement } from '@/lib/seller'
import { hashJson, matchingHubList, verifyStatement } from '@/lib/statement'
import { StatementView } from '../../agents/_components/statement-view'
import { VerifyPanel } from '../../agents/_components/verify-panel'

// A revenue statement opened by its IPFS CID (TRD 2.1, 6.7). Tachi Signet has no ENS, so its statement can't be
// found through an `audit-link` record; this page is the way in. Works for any chain's statement.
const TACHI_CHAIN_ID = 1413695561
const TACHI_EXPLORER = 'https://signet.tachibtcscan.com'

export default function StatementByCid({ params }: PageProps<'/statements/[cid]'>) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10">
      <Link href="/" className="text-sm text-zinc-500 underline">← Agent directory</Link>
      <Suspense fallback={<p className="mt-6 text-sm text-zinc-500">Reading IPFS…</p>}>
        {params.then(({ cid }) => <Detail cid={decodeURIComponent(cid)} />)}
      </Suspense>
    </main>
  )
}

async function Detail({ cid }: { cid: string }) {
  const f = await fetchStatement(`ipfs://${cid}`)
  if (f.status !== 'ok') {
    const msg = f.status === 'error' ? f.error : 'no CID'
    return <p className="mt-6 text-sm text-red-600">Could not load the statement <code>{cid}</code>: {msg}</p>
  }
  const s = f.statement
  const v = await verifyStatement(s)
  const hubList = matchingHubList(s, HUB_LIST)
  const auditor = process.env.NOCAP_AUDITOR_ADDRESS
  const explorer = s.chainId === CHAIN_ID ? EXPLORER : s.chainId === TACHI_CHAIN_ID ? TACHI_EXPLORER : null
  const chain = s.chainId === TACHI_CHAIN_ID ? 'Tachi Signet' : s.chainId === CHAIN_ID ? 'Sepolia' : `chain ${s.chainId}`
  return (
    <>
      <h1 className="mt-4 text-2xl font-semibold">Revenue statement on {chain}</h1>
      <p className="mt-1 text-sm text-zinc-500">
        Opened by CID <code>{cid}</code>, generated {s.generatedAt}. No ENS name is involved, so there are no ENS records to cross-check.
      </p>
      <div className="mt-6 grid gap-6">
        <StatementView s={s} hubList={hubList} explorer={explorer} />
        <VerifyPanel
          s={s}
          v={v}
          source={{ cid: f.cid, url: f.url, cidMatches: f.cidMatches }}
          ens={null}
          expectedAuditor={auditor && isAddress(auditor) ? auditor : null}
          hubListMatches={hubList !== null}
          seedListMatches={hashJson(SEED_LIST) === s.seedListHash}
        />
      </div>
    </>
  )
}
