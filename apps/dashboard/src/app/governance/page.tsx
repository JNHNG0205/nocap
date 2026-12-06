import type { Metadata } from 'next'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { ACCOUNT, EXPLORER, readGovernance, short, type Governance, type Request, type Tx } from '@/lib/governance'
import { IconChevron } from '../_components/icons'
import { Busy, Leader, Sk, Slip, Tag } from '../_components/receipt'
import { Countdown } from './countdown'

export const metadata: Metadata = { title: 'NoCap governance', description: 'Bloxchain governed account: requests, time-locks, approvals and rejected attempts, read live from Sepolia' }

// TRD 9 and 11, PRD 9.3: a register journal of the governed account. Every value is read live from Sepolia.
// lib/governance exposes one read (readGovernance), so the sections below share one Suspense boundary; the heading
// and account address are constants and render at once.
export default function GovernancePage() {
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">Governance</h1>
      <p className="mt-3 max-w-[70ch] text-pretty text-ink-2">
        Every sensitive action (slash, evaluator list, seed list, feedback override) goes through one Bloxchain governed account. One role requests, the
        time-lock runs, a different role approves or cancels. No single key does both.
      </p>
      <p className="mt-2 text-sm text-ink-2">
        Account <A href={`${EXPLORER}/address/${ACCOUNT}`} mono>{ACCOUNT}</A>
      </p>
      <Suspense fallback={<JournalSkeleton />}>
        <Live />
      </Suspense>
    </>
  )
}

const RECENT = 3600n // the highlight window: one hour of chain time

async function Live() {
  await connection() // fresh on every request: statuses and countdowns change
  let g: Governance
  try {
    g = await readGovernance()
  } catch (e) {
    console.error('governance view:', e)
    return (
      <Journal title="Could not read the governed account">
        <p className="text-sm">
          Reading Sepolia failed: {(e as Error).message.split('\n')[0]}. The public RPC may be rate-limiting this server; reload in a minute.
        </p>
      </Journal>
    )
  }
  // Ranked by unlock time: the request that can be approved soonest is first.
  const pending = g.requests.filter((r) => r.status === 'PENDING').sort((a, b) => (a.releaseTime < b.releaseTime ? -1 : a.releaseTime > b.releaseTime ? 1 : 0))
  const history = g.requests.filter((r) => r.status !== 'PENDING').sort((a, b) => (a.txId < b.txId ? 1 : -1))
  // "Changed in the last hour" only when the chain proves it: a request is created at releaseTime - timeLock, and an
  // approval can only land after releaseTime. Rejected attempts carry their own block time.
  const since = g.chainTime - RECENT
  const requestedAt = (r: Request) => r.releaseTime - g.timeLockSec
  const pendingChanged = (r: Request) => requestedAt(r) >= since || (r.releaseTime >= since && r.releaseTime <= g.chainTime)
  // A setup meta-transaction is requested and approved in one tx, so only its request time bounds it.
  const historyChanged = (r: Request) => {
    const oneTx = r.requested && r.settled && r.requested.hash === r.settled.hash
    return (r.status === 'CANCELLED' || oneTx ? requestedAt(r) : r.releaseTime) >= since
  }
  const rejectedChanged = (time: string) => {
    const t = Date.parse(time)
    return Number.isFinite(t) && BigInt(Math.floor(t / 1000)) >= since
  }
  return (
    <div className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:gap-10">
      <div className="grid min-w-0 gap-8">
        <Journal
          title="Pending requests"
          count={pending.length}
          note={`Ranked by unlock time. The EXECUTOR can approve once the time-lock has run, or cancel at any time. Ledger ids pending: ${g.pending.join(', ') || 'none'}.`}
        >
          {pending.length === 0 ? (
            <Empty>Nothing is waiting on a time-lock. A new request appears here with a live countdown as soon as a role submits it.</Empty>
          ) : (
            <ol className="grid">
              {pending.map((r) => (
                <RequestRow key={r.txId.toString()} r={r} changed={pendingChanged(r)}>
                  <div className="leader text-sm">
                    <span className="text-ink-2">Unlocks {iso(r.releaseTime)}</span>
                    <span className="dots" aria-hidden />
                    <span className="fig [min-width:var(--fig)]">
                      <Countdown releaseTime={Number(r.releaseTime)} />
                    </span>
                  </div>
                </RequestRow>
              ))}
            </ol>
          )}
        </Journal>

        <Journal title="Approved, executed and cancelled" count={history.length} note="Failed means the approval went through but the inner call reverted; the record and its revert are on chain.">
          {history.length === 0 ? (
            <Empty>No request has been approved or cancelled yet.</Empty>
          ) : (
            <ol className="grid">
              {history.map((r) => {
                const oneTx = r.requested && r.settled && r.requested.hash === r.settled.hash
                return (
                  <RequestRow key={r.txId.toString()} r={r} changed={historyChanged(r)} status={<Status status={r.status} />}>
                    {r.failure && <p className="text-xs text-stamp">Reverted: {r.failure}</p>}
                    <p className="text-xs text-ink-2">
                      {oneTx ? (
                        'Same tx as the request: a Bloxchain setup meta-transaction (request-and-approve, not time-locked, TRD 9.1).'
                      ) : r.settled ? (
                        <SettledBy tx={r.settled} cancelled={r.status === 'CANCELLED'} />
                      ) : (
                        'No approval or cancel event found.'
                      )}
                    </p>
                  </RequestRow>
                )
              })}
            </ol>
          )}
        </Journal>

        <Journal
          title="Rejected attempts"
          count={g.rejected.error ? undefined : g.rejected.items.length}
          note="Transactions to the account that reverted on chain: an approval before the release time, or a role acting without the grant (TRD 9.6). A revert leaves no log, so the Blockscout indexer lists them (latest 50 incoming, refreshed about once a minute); the call and revert reason are decoded here."
        >
          {g.rejected.error ? (
            <p className="text-sm">Could not read the Blockscout indexer: {g.rejected.error}. Rejected attempts can&apos;t be listed until it answers.</p>
          ) : g.rejected.items.length === 0 ? (
            <Empty>No transaction to the account has reverted yet. An early approval or an unauthorised call would print here in red.</Empty>
          ) : (
            <ol className="grid">
              {g.rejected.items.map((r) => (
                <li key={r.hash} className={`rule-dash grid gap-1 px-2 py-3 first:border-t-0 ${rejectedChanged(r.time) ? 'changed' : ''}`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="stamp">REVERTED</span>
                    <span className="min-w-0 break-all font-mono text-sm">{r.call}</span>
                  </div>
                  <p className="text-sm text-stamp">{r.reason}</p>
                  <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-2">
                    <span className="font-mono">{r.time}</span> from <Roles names={r.fromRoles} /> <Addr a={r.from} /> in <TxLink hash={r.hash} />
                    {rejectedChanged(r.time) && <ChangedNote />}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Journal>

        <Journal
          title="Disputes and slashes"
          count={g.challenges.length}
          note="SellerStake link challenges (TRD 9.4): the submitted link, the seller's dispute evidence, and the slash if governance executed one. Amounts in the smallest unit of MockUSDC."
        >
          {g.challenges.length === 0 ? (
            <Empty>No link challenge has been submitted to SellerStake yet. Anyone who can prove a buyer is linked to a seller can file one for a bounty.</Empty>
          ) : (
            <ol className="grid">
              {g.challenges.map((c) => (
                <li key={c.id.toString()} className="rule-dash grid gap-2 px-2 py-3 first:border-t-0">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-mono font-semibold">#{c.id.toString()}</span>
                    <span className={c.slash ? 'font-semibold text-stamp' : ''}>{c.status}</span>
                    {c.status === 'Open' && <span className="text-xs text-ink-2">expires {iso(c.expiresAt)}</span>}
                  </div>
                  <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-ink-2">Seller</dt>
                    <dd><Addr a={c.seller} /></dd>
                    <dt className="text-ink-2">Buyer</dt>
                    <dd><Addr a={c.buyer} /></dd>
                    <dt className="text-ink-2">Challenger</dt>
                    <dd><Addr a={c.challenger} /></dd>
                    <dt className="text-ink-2">Fake amount</dt>
                    <dd className="font-mono">{c.fakeAmount.toString()}</dd>
                    <dt className="text-ink-2">Link evidence</dt>
                    <dd className="flex flex-wrap gap-x-2"><Cid cid={c.linkCid} /> <TxLink hash={c.linkTx} /></dd>
                    <dt className="text-ink-2">Disputes</dt>
                    <dd>
                      {c.disputes.length === 0 ? (
                        <span className="text-ink-2">none</span>
                      ) : (
                        c.disputes.map((d) => (
                          <div key={d.tx} className="flex flex-wrap gap-x-2">
                            <Cid cid={d.cid} /> <TxLink hash={d.tx} />
                          </div>
                        ))
                      )}
                    </dd>
                    <dt className="text-ink-2">Slash</dt>
                    <dd>
                      {c.slash ? (
                        <span className="text-stamp">
                          slashed <span className="font-mono">{c.slash.slashed.toString()}</span>, reward <span className="font-mono">{c.slash.reward.toString()}</span>, burned{' '}
                          <span className="font-mono">{c.slash.burned.toString()}</span> <TxLink hash={c.slash.tx} />
                        </span>
                      ) : (
                        <span className="text-ink-2">none</span>
                      )}
                    </dd>
                  </dl>
                </li>
              ))}
            </ol>
          )}
        </Journal>
      </div>

      <div className="grid min-w-0 gap-8">
        <Account g={g} />

        <Journal title="Evaluators" count={g.evaluators.length} note="Approved in EvaluatorRegistry; jobs are assigned round-robin, skipping the job's own buyer or seller.">
          {g.evaluators.length === 0 ? (
            <Empty>No evaluator is approved, so no job can be funded until governance adds one.</Empty>
          ) : (
            <ol className="grid gap-1.5 text-sm">
              {g.evaluators.map((e, i) => (
                <li key={e} className="grid grid-cols-[1.5rem_minmax(0,1fr)]">
                  <span className="font-mono text-ink-2">{i + 1}.</span>
                  <Addr a={e} />
                </li>
              ))}
            </ol>
          )}
        </Journal>

        <Journal title="Seed list" note="The independent origins the auditor trusts (TRD 6.5 rule 5). Changed only through the account.">
          <div className="grid gap-1.5 text-sm">
            <Leader label="Version" value={g.seedList.version.toString()} />
            <div>
              <p className="text-ink-2">Hash</p>
              <p className="break-all font-mono text-xs">{g.seedList.hash}</p>
            </div>
          </div>
        </Journal>

        <Journal title="Governed contracts" note="Each contract's governance() must be this account.">
          <ul className="grid gap-3 text-sm">
            {g.targets.map((t) => (
              <li key={t.name}>
                <div className="leader">
                  <span className="font-medium">{t.name}</span>
                  <span className="dots" aria-hidden />
                  <span className={`fig font-sans ${t.governedByAccount ? '' : 'font-semibold text-stamp'}`}>{t.governedByAccount ? 'governed' : 'not governed'}</span>
                </div>
                <p className="text-xs text-ink-2">
                  <Addr a={t.address} />, governance() <Addr a={t.governance} />
                </p>
                {t.note && <p className="text-xs text-ink-2">{t.note}</p>}
              </li>
            ))}
          </ul>
        </Journal>

        <Journal title="Roles and grants" note="getSupportedRoles, getAuthorizedWallets, getActiveRolePermissions. Every role key is held by the NoCap team for the demo.">
          <ul className="grid gap-4 text-sm">
            {g.roles.map((r) => (
              <li key={r.name} className="grid gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold">{r.name}</span>
                  <Tag>Team-held key (demo)</Tag>
                </div>
                <div className="grid gap-0.5 text-xs">
                  {r.wallets.length === 0 ? <span className="text-ink-2">no wallet</span> : r.wallets.map((w) => <Addr key={w} a={w} />)}
                </div>
                {r.grants.length === 0 ? (
                  <p className="text-xs text-ink-2">no grants</p>
                ) : (
                  <details className="text-xs">
                    <summary className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">
                      <IconChevron className="chev size-3" /> {r.grants.length} grant{r.grants.length === 1 ? '' : 's'}
                    </summary>
                    <ul className="mt-1 grid gap-0.5">
                      {r.grants.map((p) => (
                        // Long tuple signatures (meta-tx handlers) are shortened; the full one is in the tooltip.
                        <li key={p.signature} className="break-all font-mono" title={p.signature}>
                          {p.signature.length > 60 ? `${p.signature.split('(')[0]}(…)` : p.signature}: {p.actions.join(', ')}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </Journal>
      </div>
    </div>
  )
}

function Account({ g }: { g: Governance }) {
  const DEAD = '0x000000000000000000000000000000000000dead'
  const frozen = g.broadcasters.length > 0 && g.broadcasters.every((b) => b.toLowerCase() === DEAD)
  return (
    <Slip>
      <p className="text-center text-base font-semibold">Governed account</p>
      <p className="mt-1 text-center text-xs text-ink-2">Bloxchain {g.protocolVersion} on Sepolia</p>
      <div className="rule-dash mt-4 grid gap-1.5 pt-3 text-sm">
        <Leader label="Time-lock" value={duration(g.timeLockSec)} />
        <Leader label="Owner" value={<Addr a={g.owner} />} />
        <Leader label="Recovery" value={<Addr a={g.recovery} />} />
        <Leader label="Broadcaster" value={g.broadcasters.length ? <Addr a={g.broadcasters[0]} /> : <span className="text-ink-2">none</span>} />
        {g.broadcasters.slice(1).map((b) => (
          <Leader key={b} label="" value={<Addr a={b} />} />
        ))}
        <p className="text-xs text-ink-2">
          {frozen ? 'Frozen: Bloxchain config can no longer change (TRD 9.1).' : 'Not frozen yet: config meta-transactions are still possible (TRD 9.1).'}
        </p>
      </div>
      <div className="rule-dash mt-3 pt-3 text-xs text-ink-2">
        Chain time <span className="font-mono text-ink">{iso(g.chainTime)}</span>, latest block
      </div>
    </Slip>
  )
}

function RequestRow({ r, changed, status, children }: { r: Request; changed: boolean; status?: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className={`rule-dash grid gap-1 px-2 py-3 first:border-t-0 ${changed ? 'changed' : ''}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono font-semibold">#{r.txId.toString()}</span>
        <span className="min-w-0 break-all font-mono text-sm">
          {r.targetName}.{r.call}
        </span>
        {status && <span className="ml-auto">{status}</span>}
      </div>
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-2">
        {r.operationName} on <Addr a={r.target} />, requested by <Roles names={r.requesterRoles} /> <Addr a={r.requester} />
        {r.requested && (
          <>
            {' '}
            in <TxLink hash={r.requested.hash} /> <span>block {r.requested.block.toString()}</span>
          </>
        )}
        {changed && <ChangedNote />}
      </p>
      {children}
    </li>
  )
}

const ChangedNote = () => <span className="font-medium text-link">changed in the last hour</span>

function SettledBy({ tx, cancelled }: { tx: Tx; cancelled: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {cancelled ? 'Cancelled' : 'Approved'} in <TxLink hash={tx.hash} /> by <Roles names={tx.fromRoles} /> <Addr a={tx.from} /> <span>block {tx.block.toString()}</span>
    </span>
  )
}

function Status({ status }: { status: string }) {
  if (status === 'FAILED') return <span className="stamp">FAILED</span>
  if (status === 'COMPLETED') return <Tag>approved, executed</Tag>
  if (status === 'CANCELLED') return <Tag tone="muted">cancelled</Tag>
  return <Tag tone="muted">{status.toLowerCase()}</Tag>
}

const iso = (sec: bigint) => new Date(Number(sec) * 1000).toISOString().replace('.000Z', 'Z').replace('T', ' ')
function duration(sec: bigint) {
  const s = Number(sec)
  return s % 86400 === 0 ? `${s / 86400} day${s === 86400 ? '' : 's'}` : `${s} s`
}

/** A journal section: a paper panel with a heading, its count on the figure column, and a short note. */
function Journal({ title, count, note, children }: { title: string; count?: number; note?: string; children: React.ReactNode }) {
  return (
    <section className="panel p-5">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-base font-semibold">{title}</h2>
        {count !== undefined && <span className="font-mono text-base tabular-nums">{count}</span>}
      </div>
      {note && <p className="mt-1 max-w-[70ch] text-sm text-ink-2">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

const Empty = ({ children }: { children: React.ReactNode }) => <p className="max-w-[60ch] text-sm text-ink-2">{children}</p>

function A({ href, children, mono }: { href: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <a className={`lnk ${mono ? 'break-all font-mono' : ''}`} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}
function Addr({ a }: { a: string }) {
  return (
    <A href={`${EXPLORER}/address/${a}`} mono>
      <span title={a}>{short(a)}</span>
    </A>
  )
}
function TxLink({ hash }: { hash: string }) {
  return (
    <A href={`${EXPLORER}/tx/${hash}`} mono>
      <span title={hash}>{hash.slice(0, 10)}…</span>
    </A>
  )
}
function Cid({ cid }: { cid: string }) {
  return (
    <A href={`https://ipfs.io/ipfs/${cid.replace(/^ipfs:\/\//, '')}`} mono>
      {cid.length > 16 ? `${cid.slice(0, 12)}…` : cid}
    </A>
  )
}
function Roles({ names }: { names: string[] }) {
  if (names.length === 0) return <span className="text-ink-2">(no role)</span>
  return (
    <>
      {names.map((n) => (
        <span key={n} className="rounded-[2px] bg-counter px-1 font-mono text-ink">
          {n}
        </span>
      ))}
    </>
  )
}

function JournalSkeleton() {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => (
      <div key={i} className="rule-dash grid gap-2 px-2 py-3 first:border-t-0">
        <div className="flex gap-3">
          <Sk className="h-4 w-8" />
          <Sk className="h-4 w-56 max-w-full" />
        </div>
        <Sk className="h-3 w-4/5" />
        <div className="flex justify-between">
          <Sk className="h-3 w-40" />
          <Sk className="h-3 w-20" />
        </div>
      </div>
    ))
  const section = (title: string, n: number) => (
    <section className="panel p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      <Sk className="mt-2 h-3 w-3/4" />
      <div className="mt-4">{rows(n)}</div>
    </section>
  )
  return (
    <>
      <Busy>Reading the governed account on Sepolia…</Busy>
      <div aria-hidden className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:gap-10">
        <div className="grid min-w-0 gap-8">
          {section('Pending requests', 2)}
          {section('Approved, executed and cancelled', 3)}
          {section('Rejected attempts', 2)}
        </div>
        <div className="grid min-w-0 gap-8">
          <Slip>
            <Sk className="mx-auto h-4 w-36" />
            <div className="rule-dash mt-4 grid gap-2.5 pt-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex justify-between">
                  <Sk className="h-3.5 w-20" />
                  <Sk className="h-3.5 w-24" />
                </div>
              ))}
            </div>
          </Slip>
          <section className="panel p-5">
            <h2 className="text-base font-semibold">Evaluators</h2>
            <div className="mt-4 grid gap-2">
              {[0, 1, 2, 3].map((i) => (
                <Sk key={i} className="h-3.5 w-40" />
              ))}
            </div>
          </section>
        </div>
      </div>
    </>
  )
}
