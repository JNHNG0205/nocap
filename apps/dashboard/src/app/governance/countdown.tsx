'use client'
import { useSyncExternalStore } from 'react'

// One shared 1 s tick. The server snapshot is null, so the first paint shows only the on-chain release time.
const subscribe = (cb: () => void) => {
  const id = setInterval(cb, 1000)
  return () => clearInterval(id)
}
const nowSec = () => Math.floor(Date.now() / 1000)

/** Live countdown to a time-lock release time (unix seconds, read from the account's ledger). */
export function Countdown({ releaseTime }: { releaseTime: number }) {
  const now = useSyncExternalStore(subscribe, nowSec, () => null)
  if (now === null) return <span className="text-ink-2">counting…</span>
  const left = releaseTime - now
  if (left <= 0) return <span className="font-sans font-semibold text-ink">ready to approve</span>
  const d = Math.floor(left / 86400)
  const h = Math.floor((left % 86400) / 3600)
  const m = Math.floor((left % 3600) / 60)
  const s = left % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    <span className="font-mono tabular-nums">
      {d > 0 ? `${d}d ` : ''}
      {pad(h)}:{pad(m)}:{pad(s)} <span className="font-sans text-ink-2">left</span>
    </span>
  )
}
