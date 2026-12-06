'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

/** Open a revenue statement by IPFS CID: the way in for Tachi, which has no ENS (TRD 2.1). */
export function CidForm() {
  const router = useRouter()
  const [v, setV] = useState('')
  return (
    <form
      className="mt-6 flex max-w-2xl flex-wrap items-center gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        const cid = v.trim().replace(/^ipfs:\/\//, '').replace(/^\/?ipfs\//, '')
        if (cid) router.push(`/statements/${encodeURIComponent(cid)}`)
      }}
    >
      <label htmlFor="cid" className="text-ink-2">
        Have a statement CID? (Tachi has no ENS)
      </label>
      <span className="flex w-full min-w-0 gap-2 sm:w-auto sm:flex-1">
        <input
          id="cid"
          value={v}
          onChange={(e) => setV(e.target.value)}
          placeholder="bafkrei… or ipfs://…"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-[3px] border border-ink-2/60 bg-paper px-2.5 py-1.5 font-mono text-sm placeholder:text-ink-2"
        />
        <button className="rounded-[3px] border border-ink/70 bg-paper px-3 py-1.5 font-medium hover:bg-counter">Open receipt</button>
      </span>
    </form>
  )
}
