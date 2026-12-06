'use client'

import { useState } from 'react'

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
      <button onClick={go} disabled={state === 'running'} className="rounded bg-zinc-900 px-3 py-1 text-sm text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-black">
        {state === 'running' ? 'Re-running from chain data… (can take minutes)' : 'Re-run the audit now'}
      </button>
      {r && (
        <div className="mt-2 text-sm" role="status">
          {r.error ? (
            <p className="text-red-600">Re-run failed: {r.error}</p>
          ) : (
            <p className={r.match ? 'font-semibold text-green-700' : 'font-semibold text-red-600'}>{r.match ? 'MATCH: the statement reproduces byte for byte' : 'No match'}</p>
          )}
          {r.output && <pre className="mt-1 overflow-x-auto rounded bg-zinc-100 p-3 text-xs dark:bg-zinc-900">{r.output}</pre>}
        </div>
      )}
    </div>
  )
}
