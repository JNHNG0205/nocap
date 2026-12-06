import type { Metadata } from 'next'
import Link from 'next/link'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { ACCOUNT, EXPLORER, readGovernance, short, type Governance, type Request, type Tx } from '@/lib/governance'
import { Countdown } from './countdown'

export const metadata: Metadata = { title: 'NoCap governance', description: 'Bloxchain governed account: requests, time-locks, approvals and rejected attempts, read live from Sepolia' }

// TRD 9 and 11, PRD 9.3: every value below is read live from Sepolia; nothing is hard-coded.
export default function GovernancePage() {
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10">
      <Link href="/" className="text-sm text-zinc-500 underline">← Agent directory</Link>
      <h1 className="mt-2 text-2xl font-semibold">NoCap governance</h1>
      <p className="mt-1 text-sm text-zinc-500">
        Every sensitive action (slash, evaluator list, seed list, feedback override) goes through one Bloxchain governed account: a role requests, the time-lock runs, a different role approves or cancels. Read live from Sepolia: the account&apos;s own ledger and events, and the governed contracts.
      </p>
      <p className="mt-1 text-sm">
        Account <A href={`${EXPLORER}/address/${ACCOUNT}`}>{ACCOUNT}</A>
      </p>
      <Suspense fallback={<p className="mt-8 text-sm text-zinc-500">Reading the governed account on Sepolia…</p>}>
        <Live />
      </Suspense>
    </main>
  )
}

async function Live() {
  await connection() // fresh on every request: statuses and countdowns change
  let g: Governance
  try {
    g = await readGovernance()
  } catch (e) {
    console.error('governance view:', e)
    return <p className="mt-8 text-sm text-red-600">Could not read Sepolia: {(e as Error).message.split('\n')[0]}</p>
  }
  const pending = g.requests.filter((r) => r.status === 'PENDING')
  const history = g.requests.filter((r) => r.status !== 'PENDING')
  return (
    <>
      <Account g={g} />

      <Section title={`Pending requests (${pending.length})`} note={`Time-locked. The EXECUTOR can approve once the release time passes, or cancel at any time. getPendingTransactions: ${g.pending.join(', ') || 'none'}.`}>
        {pending.length === 0 ? <Empty>No pending requests.</Empty> : <Requests rows={pending} pending />}
      </Section>

      <Section title={`Approved, executed and cancelled (${history.length})`} note="FAILED means the approval went through but the inner call reverted; the record and its revert are on chain.">
        {history.length === 0 ? <Empty>None yet.</Empty> : <Requests rows={history} />}
      </Section>

      <Section
        title={`Rejected attempts (${g.rejected.items.length})`}
        note="Transactions to the account that reverted on chain: an approval before the release time, a role approving or requesting without the grant (TRD 9.6). A revert leaves no log or ledger record and JSON-RPC cannot list an address's transactions, so the Blockscout indexer lists them (latest 50 incoming transactions, refreshed about once a minute); call and revert reason are decoded here."
      >
        {g.rejected.error ? (
          <p className="text-sm text-red-600">Could not read the indexer: {g.rejected.error}</p>
        ) : g.rejected.items.length === 0 ? (
          <Empty>No reverted transactions to the account yet.</Empty>
        ) : (
          <Table head={['Tx', 'Time (UTC)', 'From', 'Call', 'Revert']}>
            {g.rejected.items.map((r) => (
              <tr key={r.hash} className="border-t border-zinc-200 align-top dark:border-zinc-800">
                <Td><TxLink hash={r.hash} /></Td>
                <Td>{r.time}</Td>
                <Td><Addr a={r.from} /> <Roles names={r.fromRoles} /></Td>
                <Td mono>{r.call}</Td>
                <Td className="text-red-600">{r.reason}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Section>

      <Section title={`Disputes and slashes (${g.challenges.length})`} note="SellerStake challenges (TRD 9.4): a submitted link, the seller's dispute evidence, and the slash if governance executed one. Amounts in the smallest unit of MockUSDC.">
        {g.challenges.length === 0 ? (
          <Empty>No link challenges submitted to SellerStake yet.</Empty>
        ) : (
          <Table head={['Id', 'Seller', 'Buyer', 'Challenger', 'Fake amount', 'Status', 'Evidence', 'Disputes', 'Slash']}>
            {g.challenges.map((c) => (
              <tr key={c.id.toString()} className="border-t border-zinc-200 align-top dark:border-zinc-800">
                <Td>{c.id.toString()}</Td>
                <Td><Addr a={c.seller} /></Td>
                <Td><Addr a={c.buyer} /></Td>
                <Td><Addr a={c.challenger} /></Td>
                <Td>{c.fakeAmount.toString()}</Td>
                <Td>{c.status}{c.status === 'Open' && <> · expires {iso(c.expiresAt)}</>}</Td>
                <Td><Cid cid={c.linkCid} /> <TxLink hash={c.linkTx} /></Td>
                <Td>{c.disputes.length === 0 ? <span className="text-zinc-400">none</span> : c.disputes.map((d) => <div key={d.tx}><Cid cid={d.cid} /> <TxLink hash={d.tx} /></div>)}</Td>
                <Td>{c.slash ? <>slashed {c.slash.slashed.toString()}, reward {c.slash.reward.toString()}, burned {c.slash.burned.toString()} <TxLink hash={c.slash.tx} /></> : <span className="text-zinc-400">none</span>}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Section>

      <Section title="Governed contracts">
        <Table head={['Contract', 'Address', 'governance()', 'Governed by the account']}>
          {g.targets.map((t) => (
            <tr key={t.name} className="border-t border-zinc-200 align-top dark:border-zinc-800">
              <Td>{t.name}</Td>
              <Td><Addr a={t.address} /></Td>
              <Td><Addr a={t.governance} /></Td>
              <Td>{t.governedByAccount ? <span className="text-emerald-700 dark:text-emerald-400">yes</span> : <span className="text-amber-700 dark:text-amber-400">no</span>}{t.note && <div className="text-xs text-zinc-500">{t.note}</div>}</Td>
            </tr>
          ))}
        </Table>
        <dl className="mt-4 grid grid-cols-[12rem_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-zinc-500">Approved evaluators ({g.evaluators.length})</dt>
          <dd>{g.evaluators.length === 0 ? <span className="text-zinc-400">none</span> : g.evaluators.map((e) => <div key={e}><Addr a={e} full /></div>)}</dd>
          <dt className="text-zinc-500">Seed list version</dt>
          <dd>{g.seedList.version.toString()}</dd>
          <dt className="text-zinc-500">Seed list hash</dt>
          <dd className="break-all font-mono">{g.seedList.hash}</dd>
        </dl>
      </Section>

      <Section title="Roles and grants" note="Read from the account (getSupportedRoles, getAuthorizedWallets, getActiveRolePermissions). All role keys are held by the NoCap team for the demo.">
        <Table head={['Role', 'Wallets', 'Grants (function: actions)']}>
          {g.roles.map((r) => (
            <tr key={r.name} className="border-t border-zinc-200 align-top dark:border-zinc-800">
              <Td mono>{r.name} <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-xs text-amber-900">Team-held key (demo)</span></Td>
              <Td>{r.wallets.map((w) => <div key={w}><Addr a={w} /></div>)}</Td>
              <Td>
                {r.grants.length === 0 ? <span className="text-zinc-400">none</span> : (
                  <details open={r.grants.length <= 8}>
                    <summary className="cursor-pointer text-xs">{r.grants.length} grant{r.grants.length === 1 ? '' : 's'}</summary>
                    {r.grants.map((p) => (
                      // Long tuple signatures (meta-tx handlers) are shortened; the full one is in the tooltip.
                      <div key={p.signature} className="font-mono text-xs" title={p.signature}>
                        {p.signature.length > 60 ? `${p.signature.split('(')[0]}(…)` : p.signature}: {p.actions.join(', ')}
                      </div>
                    ))}
                  </details>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Section>
    </>
  )
}

function Account({ g }: { g: Governance }) {
  const DEAD = '0x000000000000000000000000000000000000dead'
  const frozen = g.broadcasters.length > 0 && g.broadcasters.every((b) => b.toLowerCase() === DEAD)
  return (
    <dl className="mt-6 grid grid-cols-[12rem_1fr] gap-x-4 gap-y-1 rounded-lg border border-zinc-200 p-4 text-sm dark:border-zinc-800">
      <dt className="text-zinc-500">Bloxchain protocol</dt>
      <dd>{g.protocolVersion}</dd>
      <dt className="text-zinc-500">Time-lock period</dt>
      <dd>{duration(g.timeLockSec)}</dd>
      <dt className="text-zinc-500">Owner</dt>
      <dd><Addr a={g.owner} full /></dd>
      <dt className="text-zinc-500">Broadcaster</dt>
      <dd>
        {g.broadcasters.map((b) => <Addr key={b} a={b} full />)}{' '}
        {frozen
          ? <span className="text-emerald-700 dark:text-emerald-400">frozen: Bloxchain config can no longer change (TRD 9.1)</span>
          : <span className="text-amber-700 dark:text-amber-400">not frozen yet: config meta-transactions still possible (TRD 9.1)</span>}
      </dd>
      <dt className="text-zinc-500">Recovery</dt>
      <dd><Addr a={g.recovery} full /></dd>
      <dt className="text-zinc-500">Chain time</dt>
      <dd>{iso(g.chainTime)} (latest block)</dd>
    </dl>
  )
}

function Requests({ rows, pending }: { rows: Request[]; pending?: boolean }) {
  return (
    <Table head={['Id', 'Action', 'Requested by', pending ? 'Release time (UTC)' : 'Status', pending ? 'Time-lock' : 'Approved / cancelled in']}>
      {rows.map((r) => {
        const oneTx = r.requested && r.settled && r.requested.hash === r.settled.hash
        return (
          <tr key={r.txId.toString()} className="border-t border-zinc-200 align-top dark:border-zinc-800">
            <Td>{r.txId.toString()}</Td>
            <Td>
              <div className="font-mono">{r.targetName}.{r.call}</div>
              <div className="text-xs text-zinc-500">{r.operationName} · target <Addr a={r.target} /></div>
            </Td>
            <Td>
              <Roles names={r.requesterRoles} /> <Addr a={r.requester} />
              {r.requested && <div className="text-xs"><TxLink hash={r.requested.hash} /> block {r.requested.block.toString()}</div>}
            </Td>
            {pending ? (
              <>
                <Td>{iso(r.releaseTime)}</Td>
                <Td><Countdown releaseTime={Number(r.releaseTime)} /></Td>
              </>
            ) : (
              <>
                <Td>
                  <StatusBadge status={r.status} />
                  {r.failure && <div className="text-xs text-red-600">{r.failure}</div>}
                </Td>
                <Td>
                  {oneTx ? (
                    <span className="text-xs text-zinc-500">same tx as the request: a Bloxchain setup meta-transaction (request-and-approve, not time-locked, TRD 9.1)</span>
                  ) : r.settled ? (
                    <SettledBy tx={r.settled} />
                  ) : (
                    <span className="text-zinc-400">no event found</span>
                  )}
                </Td>
              </>
            )}
          </tr>
        )
      })}
    </Table>
  )
}

function SettledBy({ tx }: { tx: Tx }) {
  return <><TxLink hash={tx.hash} /> by <Roles names={tx.fromRoles} /> <Addr a={tx.from} /> <span className="text-xs text-zinc-500">block {tx.block.toString()}</span></>
}

function StatusBadge({ status }: { status: string }) {
  const label: Record<string, [string, string]> = {
    COMPLETED: ['approved, executed', 'bg-emerald-100 text-emerald-900'],
    FAILED: ['approved, execution failed', 'bg-red-100 text-red-900'],
    CANCELLED: ['cancelled', 'bg-zinc-200 text-zinc-800'],
  }
  const [text, cls] = label[status] ?? [status.toLowerCase(), 'bg-zinc-100 text-zinc-800']
  return <span className={`rounded px-2 py-0.5 text-xs ${cls}`}>{text}</span>
}

const iso = (sec: bigint) => new Date(Number(sec) * 1000).toISOString().replace('.000Z', 'Z')
function duration(sec: bigint) {
  const s = Number(sec)
  return s % 86400 === 0 ? `${s / 86400} day${s === 86400 ? '' : 's'} (${s} s)` : `${s} s`
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold">{title}</h2>
      {note && <p className="mt-1 text-sm text-zinc-500">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  )
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-50 text-zinc-500 dark:bg-zinc-900">
          <tr>{head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function Td({ children, mono, className = '' }: { children: React.ReactNode; mono?: boolean; className?: string }) {
  return <td className={`px-3 py-2 ${mono ? 'font-mono break-all' : ''} ${className}`}>{children}</td>
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-zinc-500">{children}</p>

function A({ href, children }: { href: string; children: React.ReactNode }) {
  return <a className="underline" href={href} target="_blank" rel="noreferrer">{children}</a>
}
function Addr({ a, full }: { a: string; full?: boolean }) {
  return <A href={`${EXPLORER}/address/${a}`}><span className="font-mono" title={a}>{full ? a : short(a)}</span></A>
}
function TxLink({ hash }: { hash: string }) {
  return <A href={`${EXPLORER}/tx/${hash}`}><span className="font-mono" title={hash}>tx {hash.slice(0, 10)}…</span></A>
}
function Cid({ cid }: { cid: string }) {
  return <A href={`https://ipfs.io/ipfs/${cid.replace(/^ipfs:\/\//, '')}`}><span className="font-mono">{cid.length > 16 ? `${cid.slice(0, 12)}…` : cid}</span></A>
}
function Roles({ names }: { names: string[] }) {
  if (names.length === 0) return <span className="text-xs text-zinc-500">(no role)</span>
  return <>{names.map((n) => <span key={n} className="mr-1 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-xs dark:bg-zinc-800">{n}</span>)}</>
}
