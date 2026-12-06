import { isAddress } from 'viem'
import { DEMO_HUB_TYPES, isTxHash, type Hub } from '@/lib/statement'
import { IconCheck, IconCross, IconDash } from '../../_components/icons'
import { Tag } from '../../_components/receipt'

export { money } from '../../_components/receipt'

/** Explorer base URL, or null when there must be no links (e.g. a test fixture whose hashes are synthetic). */
export type Explorer = string | null

const short = (v: string) => `${v.slice(0, 8)}…${v.slice(-6)}`

export function Tx({ h, explorer }: { h?: string; explorer: Explorer }) {
  if (!h) return <span className="text-ink-2">none</span>
  if (!explorer || !isTxHash(h)) return <code title={h}>{short(h)}</code>
  return (
    <a className="lnk font-mono" href={`${explorer}/tx/${h}`} title={h} target="_blank" rel="noreferrer">
      {short(h)}
    </a>
  )
}

/** hubs: from the hub list; roles: the audited seller and its declared ENSIP-28 accounts. Keys lowercase. */
export type AddrTags = { hubs?: Map<string, Hub>; roles?: Map<string, string> }

export function Addr({ a, explorer, tags }: { a: string; explorer: Explorer; tags?: AddrTags }) {
  const hub = tags?.hubs?.get(a.toLowerCase())
  const role = tags?.roles?.get(a.toLowerCase())
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {explorer && isAddress(a) ? (
        <a className="lnk font-mono" href={`${explorer}/address/${a}`} title={a} target="_blank" rel="noreferrer">
          {short(a)}
        </a>
      ) : (
        <code title={a}>{short(a)}</code>
      )}
      {role && <Tag tone="muted">{role}</Tag>}
      {hub && <HubBadge hub={hub} />}
    </span>
  )
}

export function HubBadge({ hub }: { hub: Hub }) {
  return (
    <>
      <Tag tone="muted" title={hub.name}>hub: {hub.type}</Tag>
      {/* TRD 6.3, 12.3: simulated exchanges and the team's gas faucet are demo actors, and say so. */}
      {DEMO_HUB_TYPES.has(hub.type) && <Tag>Demo actor (team-run)</Tag>}
    </>
  )
}

/** One verification line: drawn check, cross, or dash for "not checked". */
export function Check({ ok, children }: { ok: boolean | null; children: React.ReactNode }) {
  const [Icon, tone, label] = ok === null ? [IconDash, 'text-ink-2', 'not checked'] : ok ? [IconCheck, 'text-ink', 'passed'] : [IconCross, 'text-stamp', 'failed']
  return (
    <li className="grid grid-cols-[1.25rem_1fr] gap-2">
      <Icon className={`mt-0.5 ${tone}`} label={label} />
      <div className="min-w-0 break-words">{children}</div>
    </li>
  )
}
