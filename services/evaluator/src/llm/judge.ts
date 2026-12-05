/*
 * Build-time findings (claude-api skill, cached model table 2026-11-03; @anthropic-ai/sdk 1.17.0):
 * - `claude-haiku-5-5` is a valid id ($0.10/$0.50 per MTok).
 * - Sampling: non-default `temperature`/`top_p`/`top_k` return 400 on Haiku 5.5, so we send NONE.
 *   Determinism comes from strict parsing and the unsure fallback, not temperature 0.
 * - Thinking is adaptive and ON by default (eats max_tokens=300). `{type:'disabled'}` is accepted only at
 *   effort high or below; default effort is medium, so we send thinking disabled and leave effort unset.
 * - Structured output: `output_config.format = {type:'json_schema', schema}`. Used, but the reply is still
 *   strictly re-parsed (defence in depth).
 * - 4xx (401/400/403/404) are treated as LlmUnavailableError: a misconfigured key/model is an outage of the
 *   judge, and must never become a verdict. Only unparseable model OUTPUT becomes `unsure`.
 */
import Anthropic from '@anthropic-ai/sdk'
import { LlmUnavailableError } from '../errors.js'
import type { Judge, JudgeResult } from '../types.js'
import { PROMPT_VERSION, SYSTEM_PROMPT, buildUserPrompt } from './prompt.js'

type Client = {
  messages: {
    create: (
      p: Anthropic.MessageCreateParamsNonStreaming,
      o?: { timeout?: number },
    ) => Promise<{ content: Array<{ type: string; text?: string }> }>
  }
}

const ATTEMPTS = 3
const TIMEOUT_MS = 30_000
const SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string', enum: ['pass', 'fail', 'unsure'] }, reason: { type: 'string' } },
  required: ['verdict', 'reason'],
  additionalProperties: false,
}

/** Strict JSON.parse + exact shape. null if invalid. */
const parseStrict = (text: string): { verdict: JudgeResult['verdict']; reason: string } | null => {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const keys = Object.keys(o)
  if (keys.length !== 2 || !keys.includes('verdict') || !keys.includes('reason')) return null
  if (o.verdict !== 'pass' && o.verdict !== 'fail' && o.verdict !== 'unsure') return null
  if (typeof o.reason !== 'string') return null
  return { verdict: o.verdict, reason: o.reason.slice(0, 200) }
}

export function createClaudeJudge(opts: {
  apiKey: string
  model?: string
  client?: Client
  maxTokens?: number
}): Judge {
  const model = opts.model ?? 'claude-haiku-5-5'
  const maxTokens = opts.maxTokens ?? 300
  const client: Client = opts.client ?? (new Anthropic({ apiKey: opts.apiKey, maxRetries: 0 }) as unknown as Client)

  return async (request, deliverable) => {
    const user = buildUserPrompt(request, deliverable)
    let lastRaw = ''
    let lastErr: unknown
    let malformed = 0
    for (let i = 0; i < ATTEMPTS; i++) {
      let text: string
      try {
        const res = await client.messages.create(
          {
            model,
            max_tokens: maxTokens,
            system: SYSTEM_PROMPT,
            thinking: { type: 'disabled' },
            output_config: { format: { type: 'json_schema', schema: SCHEMA } },
            messages: [{ role: 'user', content: user }],
          },
          { timeout: TIMEOUT_MS },
        )
        text = res.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('')
      } catch (e) {
        lastErr = e // network, 429, 5xx, 529, timeout, and 4xx config errors: no verdict
        continue
      }
      lastRaw = text
      const p = parseStrict(text)
      if (p) return { ...p, raw: text, model, promptVersion: PROMPT_VERSION }
      malformed++
    }
    // Any attempt that threw (and no valid verdict) is an outage, never a verdict.
    if (malformed < ATTEMPTS)
      throw new LlmUnavailableError(`judge unavailable: ${(lastErr as Error)?.message ?? lastErr}`, { cause: lastErr })
    return { verdict: 'unsure', reason: 'malformed model output', raw: lastRaw, model, promptVersion: PROMPT_VERSION }
  }
}
