// Shared pieces of the Till Receipt world: slips, leader lines, tags, same-scale bars, skeletons.

/** A paper slip with torn edges and a soft offset shadow. */
export function Slip({ children, className = '', print = false }: { children: React.ReactNode; className?: string; print?: boolean }) {
  return (
    <div className={`slip-shadow ${print ? 'print' : ''} ${className}`}>
      <div className="slip px-5 sm:px-6">{children}</div>
    </div>
  )
}

/** A plain paper panel on the counter. */
export function Panel({ title, note, children }: { title: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="panel p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {note && <div className="mt-1 text-sm text-ink-2">{note}</div>}
      <div className="mt-3">{children}</div>
    </section>
  )
}

/** label ........ amount, the amount on the shared figure column. */
export function Leader({ label, value, className = '', valueClass = '' }: { label: React.ReactNode; value: React.ReactNode; className?: string; valueClass?: string }) {
  return (
    <div className={`leader ${className}`}>
      <span className="min-w-0">{label}</span>
      <span className="dots" aria-hidden />
      <span className={`fig ${valueClass}`}>{value}</span>
    </div>
  )
}

/** A neutral outlined tag. Red only when it marks a VOID, return, rejection or revert. */
export function Tag({ children, tone = 'ink', title }: { children: React.ReactNode; tone?: 'ink' | 'muted' | 'stamp'; title?: string }) {
  const cls = tone === 'stamp' ? 'border-stamp text-stamp' : tone === 'muted' ? 'border-rule text-ink-2' : 'border-ink/70 text-ink'
  return (
    <span title={title} className={`inline-flex items-center whitespace-nowrap rounded-[2px] border px-1.5 py-px text-xs font-medium ${cls}`}>
      {children}
    </span>
  )
}

/** TRD 12.3: every team-run actor is labelled. */
export const DemoTag = () => <Tag>Demo actor (team-run)</Tag>

/**
 * Claimed and real as two bars on one fixed scale (`max`), so the gap is measured, not described.
 * The figures are printed next to the bars; the bars themselves are hidden from assistive tech.
 */
export function GapBars({ claimed, real, max }: { claimed: number; real: number; max: number }) {
  const pct = (v: number) => (max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0)
  return (
    <div className="grid gap-1.5" aria-hidden>
      <div className="h-2.5 bg-counter">
        <div className="h-full bg-[repeating-linear-gradient(135deg,var(--ink-2)_0_1.5px,transparent_1.5px_5px)]" style={{ width: `${pct(claimed)}%` }} />
      </div>
      <div className="h-2.5 bg-counter">
        <div className="h-full min-w-px bg-ink" style={{ width: `${pct(real)}%` }} />
      </div>
    </div>
  )
}

export function Sk({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`sk block ${className}`} />
}

/** Screen-reader text for a skeleton region. */
export const Busy = ({ children }: { children: React.ReactNode }) => (
  <p className="sr-only" role="status">
    {children}
  </p>
)

export const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`
