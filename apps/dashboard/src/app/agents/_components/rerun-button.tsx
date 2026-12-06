'use client'

import { useState } from 'react'
import { IconCheck, IconCross } from '../../_components/icons'

type Result = { match?: boolean; output?: string; error?: string }

/** Runs the auditor's rerun on the server for this statement's CID (POST /api/rerun) and shows the result. */
export function RerunButton({ cid }: { cid: string }) {
  const [state, setState] = useState<'idle' | 'running' | 'done'>('idle')
  const [r, setR] = useState<Result | null>(null)
  async function go() {
    setState('running')
    try {
      const res = await fetch('/api/rerun', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cid }) })
      setR((await res.json()) as Result)
    } catch (e) {
      setR({ error: (e as Error).message })
    }
    setState('done')
  }
  return (
    <div className="mt-3">
      <button
        onClick={go}
        disabled={state === 'running'}
        className="rounded-[3px] bg-ink px-3 py-1.5 text-sm font-medium text-paper hover:bg-ink/85 disabled:cursor-wait disabled:bg-ink-2"
      >
        {state === 'running' ? 'Re-running from chain data… (can take minutes)' : 'Re-run the audit on this server'}
      </button>
      {r && (
        <div className="mt-3 text-sm" role="status">
          {r.error ? (
            <p className="flex items-start gap-1.5 text-stamp">
              <IconCross className="mt-0.5" /> Re-run failed: {r.error}
            </p>
          ) : (
            <p className={`flex items-start gap-1.5 font-semibold ${r.match ? 'text-ink' : 'text-stamp'}`}>
              {r.match ? <IconCheck className="mt-0.5" /> : <IconCross className="mt-0.5" />}
              {r.match ? 'MATCH: the statement reproduces byte for byte' : 'MISMATCH: the re-run produced a different statement'}
            </p>
          )}
          {r.output && <pre className="mt-2 max-h-72 overflow-auto rounded-[2px] bg-counter p-3 font-mono text-xs leading-5">{r.output}</pre>}
        </div>
      )}
    </div>
  )
}
