import { Suspense } from 'react'
import { isAddress, type Address } from 'viem'
import { CHAIN_ID, EXPLORER, HUB_LIST, SEED_LIST, fetchStatement } from '@/lib/seller'
import { hashJson, matchingHubList, verifyStatement } from '@/lib/statement'
import { AuditInputs, Receipt, Reputation } from '../../agents/_components/statement-view'
import { VerifyPanel } from '../../agents/_components/verify-panel'
import { BackLink, Grid, GridSkeleton, NoReceipt } from '../../_components/receipt-layout'

// A revenue statement opened by its IPFS CID (TRD 2.1, 6.7). Tachi Signet has no ENS, so its statement can't be
// found through an `audit-link` record; this page is the way in. Works for any chain's statement.
const TACHI_CHAIN_ID = 1413695561
const TACHI_EXPLORER = 'https://signet.tachibtcscan.com'

export default function StatementByCid({ params }: PageProps<'/statements/[cid]'>) {
  return (
    <>
      <BackLink />
      <Suspense fallback={<GridSkeleton jobs={false} />}>{params.then(({ cid }) => <Detail cid={safeDecode(cid)} />)}</Suspense>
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

async function Detail({ cid }: { cid: string }) {
  const f = await fetchStatement(`ipfs://${cid}`)
  if (f.status !== 'ok') {
    const msg = f.status === 'error' ? f.error : 'that is not a CID'
    return (
      <>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight">Revenue statement</h1>
        <Grid
          receipt={
            <NoReceipt title="The statement could not be read">
              Loading <code className="break-all">{cid}</code> from IPFS failed: {msg}. Check the CID (it starts with <code>bafy</code> or{' '}
              <code>bafkrei</code>) and try again from the directory.
            </NoReceipt>
          }
          side={null}
        />
      </>
    )
  }
  const s = f.statement
  const v = await verifyStatement(s)
  const hubList = matchingHubList(s, HUB_LIST)
  const auditor = process.env.NOCAP_AUDITOR_ADDRESS
  const explorer = s.chainId === CHAIN_ID ? EXPLORER : s.chainId === TACHI_CHAIN_ID ? TACHI_EXPLORER : null
  const chain = s.chainId === TACHI_CHAIN_ID ? 'Tachi Signet' : s.chainId === CHAIN_ID ? 'Sepolia' : `chain ${s.chainId}`
  return (
    <>
      <h1 className="mt-4 text-3xl font-semibold tracking-tight">Revenue statement on {chain}</h1>
      <p className="mt-2 max-w-[70ch] text-sm text-ink-2">
        Opened by its IPFS CID. No ENS name is involved, so there are no ENS records to cross-check.
      </p>
      <Grid
        receipt={
          <Receipt
            s={s}
            hubList={hubList}
            explorer={explorer}
            source={
              <>
                CID <span className="break-all font-mono">{cid}</span>, generated {s.generatedAt}
              </>
            }
          />
        }
        side={
          <>
            <Reputation s={s} hubList={hubList} explorer={explorer} />
            <VerifyPanel
              s={s}
              v={v}
              source={{ cid: f.cid, url: f.url, cidMatches: f.cidMatches }}
              ens={null}
              expectedAuditor={auditor && isAddress(auditor) ? (auditor as Address) : null}
              hubListMatches={hubList !== null}
              seedListMatches={hashJson(SEED_LIST) === s.seedListHash}
            />
            <AuditInputs s={s} hubList={hubList} explorer={explorer} />
          </>
        }
      />
    </>
  )
}
