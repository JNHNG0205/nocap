'use client'

import { useState } from 'react'
import { IconCheck, IconCopy } from '../../_components/icons'

export function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1.5 rounded-[3px] border border-ink/60 bg-paper px-2.5 py-1 text-xs font-medium hover:bg-counter"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setState('copied')
        } catch {
          setState('failed')
        }
        setTimeout(() => setState('idle'), 1800)
      }}
    >
      {state === 'copied' ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
      <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy blocked: select the text below' : 'Copy commands'}</span>
    </button>
  )
}
