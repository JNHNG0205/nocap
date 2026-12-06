import { notFound } from 'next/navigation'
import { isAddress } from 'viem'
import type { Statement } from '@nocap/shared/statement'
import { hashJson, matchingHubList, verifyStatement, type HubList } from '@/lib/statement'
import { AuditInputs, Receipt, Reputation } from '../../agents/_components/statement-view'
import { Grid } from '../../_components/receipt-layout'
import { VerifyPanel } from '../../agents/_components/verify-panel'
import fixture from '../../../../test/fixtures/prd7-statement.json'

// DEV ONLY. Renders the PRD 7 test fixture (scripts/fixture-statement.mts) through the same components as a
// seller page, so the statement view can be checked before any statement is published. 404 outside `next dev`.
export default async function StatementPreview() {
  if (process.env.NODE_ENV !== 'development') notFound()
  const s = fixture.statement as unknown as Statement
  const hubList = matchingHubList(s, fixture.hubList as HubList)
  const auditor = process.env.NOCAP_AUDITOR_ADDRESS
  return (
    <>
      <div role="alert" className="rounded-[3px] border-2 border-stamp bg-paper p-4 text-sm">
        <p className="font-semibold text-stamp">TEST FIXTURE: NOT REAL DATA. Dev-only preview.</p>
        <p className="mt-1">{fixture._note}</p>
        <p className="mt-1">Addresses and tx hashes are synthetic, so nothing links to an explorer. The signature check is expected to fail against the real auditor address.</p>
      </div>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight">Statement preview (fixture)</h1>
      <Grid
        receipt={<Receipt s={s} hubList={hubList} explorer={null} />}
        side={<>
        <Reputation s={s} hubList={hubList} explorer={null} />
        <VerifyPanel
          s={s}
          v={await verifyStatement(s)}
          source={null}
          ens={null}
          expectedAuditor={auditor && isAddress(auditor) ? auditor : null}
          hubListMatches={hubList !== null}
          seedListMatches={hashJson(fixture.seedList) === s.seedListHash}
        />
        <AuditInputs s={s} hubList={hubList} explorer={null} />
        </>}
      />
    </>
  )
}
