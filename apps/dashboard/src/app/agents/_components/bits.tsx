import { isAddress } from 'viem'
import { DEMO_HUB_TYPES, isTxHash, type Hub } from '@/lib/statement'

/** Explorer base URL, or null when there must be no links (e.g. a test fixture whose hashes are synthetic). */
export type Explorer = string | null

const short = (v: string) => `${v.slice(0, 8)}…${v.slice(-6)}`

export function Tx({ h, explorer }: { h?: string; explorer: Explorer }) {
  if (!h) return <span className="text-zinc-400">none</span>
  if (!explorer || !isTxHash(h)) return <code title={h}>{short(h)}</code>
  return (
    <a className="font-mono underline" href={`${explorer}/tx/${h}`} title={h} target="_blank" rel="noreferrer">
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
        <a className="font-mono underline" href={`${explorer}/address/${a}`} title={a} target="_blank" rel="noreferrer">
          {short(a)}
        </a>
      ) : (
        <code title={a}>{short(a)}</code>
      )}
      {role && <Badge tone="zinc">{role}</Badge>}
      {hub && <HubBadge hub={hub} />}
    </span>
  )
}

export function HubBadge({ hub }: { hub: Hub }) {
  return (
    <>
      <Badge tone="sky" title={hub.name}>hub: {hub.type}</Badge>
      {/* TRD 6.3, 12.3: simulated exchanges and the team's gas faucet are demo actors, and say so. */}
      {DEMO_HUB_TYPES.has(hub.type) && <Badge tone="amber">Demo actor (team-run)</Badge>}
    </>
  )
}

const TONES = {
  zinc: 'bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200',
  amber: 'bg-amber-100 text-amber-900',
  sky: 'bg-sky-100 text-sky-900',
  red: 'bg-red-100 text-red-900',
  green: 'bg-green-100 text-green-900',
} as const

export function Badge({ tone, title, children }: { tone: keyof typeof TONES; title?: string; children: React.ReactNode }) {
  return (
    <span title={title} className={`rounded px-1.5 py-0.5 text-xs ${TONES[tone]}`}>
      {children}
    </span>
  )
}

export function Check({ ok, children }: { ok: boolean | null; children: React.ReactNode }) {
  const mark = ok === null ? '–' : ok ? '✓' : '✗'
  const tone = ok === null ? 'text-zinc-400' : ok ? 'text-green-600' : 'text-red-600'
  return (
    <li className="flex gap-2">
      <span className={`w-4 shrink-0 font-semibold ${tone}`}>{mark}</span>
      <div className="min-w-0 break-words">{children}</div>
    </li>
  )
}

export const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 6 })}`
