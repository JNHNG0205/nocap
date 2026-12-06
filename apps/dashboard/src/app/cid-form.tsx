'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

/** Open a revenue statement by IPFS CID: the way in for Tachi, which has no ENS (TRD 2.1). */
export function CidForm() {
  const router = useRouter()
  const [v, setV] = useState('')
  return (
    <form
      className="mt-3 flex items-center gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        const cid = v.trim().replace(/^ipfs:\/\//, '').replace(/^\/?ipfs\//, '')
        if (cid) router.push(`/statements/${encodeURIComponent(cid)}`)
      }}
    >
      <label htmlFor="cid">Statement CID</label>
      <input id="cid" value={v} onChange={(e) => setV(e.target.value)} placeholder="bafkrei… or ipfs://…" className="w-96 max-w-full rounded border border-zinc-300 bg-transparent px-2 py-1 font-mono dark:border-zinc-700" />
      <button className="rounded bg-zinc-900 px-3 py-1 text-white dark:bg-zinc-100 dark:text-black">Open</button>
    </form>
  )
}
