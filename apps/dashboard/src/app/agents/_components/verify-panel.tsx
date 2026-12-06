// Verification panel (TRD 6.8, 11): what this server checked about the statement, and the exact command to
// re-run the audit yourself. The re-run button calls /api/rerun, which runs the auditor on the server.
import type { Address } from 'viem'
import type { Statement } from '@nocap/shared/statement'
import type { Verification } from '@/lib/statement'
import { Check } from './bits'
import { CopyButton } from './copy-button'
import { RerunButton } from './rerun-button'
import { Panel } from '../../_components/receipt'

export type Source = { cid: string; url: string; cidMatches: boolean | null }
export type EnsCheck = { name: string; address: Address | null; realCustomers: string | null; auditedProfit: string | null }

export function VerifyPanel({
  s,
  v,
  source,
  ens,
  expectedAuditor,
  hubListMatches,
  seedListMatches,
}: {
  s: Statement
  v: Verification
  source: Source | null
  ens: EnsCheck | null
  expectedAuditor: Address | null
  hubListMatches: boolean
  seedListMatches: boolean
}) {
  const commit = /^git:([0-9a-f]{7,40})(-dirty)?$/.exec(s.auditorVersion)
  const command = [
    source ? `curl -sL '${source.url}' -o statement.json` : '# save the statement JSON as statement.json',
    ...(commit ? [`git checkout ${commit[1]}`] : []),
    'pnpm --filter @nocap/auditor rerun "$PWD/statement.json"',
  ].join('\n')
  return (
    <Panel title="Verification" note="Checked by this dashboard's server when the page loaded.">
      <ul className="grid gap-2.5 text-sm">
        {source && (
          <Check ok={source.cidMatches}>
            File matches its CID <code className="text-xs">{source.cid}</code>
            {source.cidMatches === null && ' (not a sha2-256 CID: not checked)'}
            {source.cidMatches === false && ': the gateway served different bytes'}
            {' · '}
            <a className="lnk" href={source.url} target="_blank" rel="noreferrer">raw JSON</a>
          </Check>
        )}
        <Check ok={v.hashMatches}>
          statementHash recomputed as keccak256 of the canonical JSON (everything but statementHash, generatedAt, auditorSignature)
          <div className="mt-1 grid grid-cols-[5.5rem_1fr] gap-x-2 text-xs"><span className="text-ink-2">published</span><code className="break-all">{s.statementHash}</code><span className="text-ink-2">recomputed</span><code className="break-all">{v.recomputedHash}</code></div>
        </Check>
        <Check ok={v.signer ? (expectedAuditor ? v.signer.toLowerCase() === expectedAuditor.toLowerCase() : null) : false}>
          {v.signer ? (
            <>
              Signed (EIP-191 over the raw hash) by <code className="text-xs">{v.signer}</code>
              {expectedAuditor
                ? v.signer.toLowerCase() === expectedAuditor.toLowerCase()
                  ? ', the NoCap auditor'
                  : `, not the NoCap auditor ${expectedAuditor}`
                : ' (NOCAP_AUDITOR_ADDRESS is not set, so the signer is shown but not compared)'}
            </>
          ) : (
            <>Not signed{v.signatureError ? `: ${v.signatureError}` : ''}</>
          )}
        </Check>
        {ens && (
          <>
            <Check ok={!!ens.address && ens.address.toLowerCase() === s.seller.toLowerCase() && s.ensName === ens.name}>
              Statement covers <code className="text-xs">{s.ensName ?? 'no ENS name'}</code> / <code className="text-xs">{s.seller}</code>; {ens.name} resolves to{' '}
              <code className="text-xs">{ens.address ?? 'nothing'}</code>
            </Check>
            <Check ok={ens.realCustomers === String(s.independentBuyers) && ens.auditedProfit === String(s.totals.real)}>
              ENS <code>real-customers</code> = {ens.realCustomers ?? 'unset'} and <code>audited-profit</code> = {ens.auditedProfit ?? 'unset'}; statement says{' '}
              {s.independentBuyers} and {s.totals.real}
            </Check>
          </>
        )}
        <Check ok={hubListMatches}>The hub list this page labels with hashes to the statement&apos;s hubListHash</Check>
        <Check ok={seedListMatches}>The seed list this page has hashes to the statement&apos;s seedListHash</Check>
      </ul>

      <div className="rule-dash mt-5 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Re-run the audit yourself</h3>
          <CopyButton text={command} />
        </div>
        <p className="mt-1 text-sm text-ink-2">
          The auditor rebuilds the statement from chain data up to block {s.period.toBlock} and prints MATCH or MISMATCH, plus the signer (TRD 6.8). The button runs it on this
          server, which holds the Etherscan key. To run it yourself, clone the repo, put <code>ETHERSCAN_API_KEY</code> in <code>services/auditor/.env</code> and run from the repo root:
        </p>
        <pre className="mt-2 overflow-x-auto rounded-[2px] bg-ink p-3 font-mono text-xs leading-5 text-paper">{command}</pre>
        {source && <RerunButton cid={source.cid} />}
        {commit?.[2] && (
          <p className="mt-2 text-sm font-medium">
            The auditor version is marked <code>-dirty</code>: it ran with uncommitted changes, so a clean checkout of {commit[1]} may not reproduce it.
          </p>
        )}
      </div>
    </Panel>
  )
}
