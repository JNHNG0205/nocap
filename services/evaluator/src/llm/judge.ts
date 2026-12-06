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

  return judgeWith(model, async (system, user) => {
    const res = await client.messages.create(
      {
        model,
        max_tokens: maxTokens,
        system,
        thinking: { type: 'disabled' },
        output_config: { format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{ role: 'user', content: user }],
      },
      { timeout: TIMEOUT_MS },
    )
    return res.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('')
  })
}

/**
 * The retry and outage rules shared by every provider: `send` returns the model's text or throws.
 * A throw (network, 429, 5xx, timeout, 4xx config error) is an outage and never a verdict; only
 * ATTEMPTS replies that all fail strict parsing become `unsure`.
 */
function judgeWith(model: string, send: (system: string, user: string) => Promise<string>): Judge {
  return async (request, deliverable) => {
    const user = buildUserPrompt(request, deliverable)
    let lastRaw = ''
    let lastErr: unknown
    let malformed = 0
    for (let i = 0; i < ATTEMPTS; i++) {
      let text: string
      try {
        text = await send(SYSTEM_PROMPT, user)
      } catch (e) {
        lastErr = e
        continue
      }
      lastRaw = text
      const p = parseStrict(text)
      if (p) return { ...p, raw: text, model, promptVersion: PROMPT_VERSION }
      malformed++
    }
    if (malformed < ATTEMPTS)
      throw new LlmUnavailableError(`judge unavailable: ${(lastErr as Error)?.message ?? lastErr}`, { cause: lastErr })
    return { verdict: 'unsure', reason: 'malformed model output', raw: lastRaw, model, promptVersion: PROMPT_VERSION }
  }
}

/**
 * OpenRouter's OpenAI-compatible chat API (https://openrouter.ai/api/v1/chat/completions).
 * `response_format` json_schema with `provider.require_parameters`, so only providers that enforce the
 * schema are routed to; the reply is still strictly re-parsed. Temperature 0 for repeatable verdicts.
 */
export function createOpenRouterJudge(opts: {
  apiKey: string
  model: string
  fetch?: typeof fetch
  maxTokens?: number
}): Judge {
  const f = opts.fetch ?? fetch
  return judgeWith(opts.model, async (system, user) => {
    const res = await f('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: opts.maxTokens ?? 300,
        temperature: 0,
        response_format: { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema: SCHEMA } },
        provider: { require_parameters: true },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`openrouter ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const j = (await res.json()) as { choices?: Array<{ message?: { content?: string | null } }>; error?: { message?: string } }
    if (j.error) throw new Error(`openrouter: ${j.error.message ?? 'error'}`) // errors can arrive with 200
    const text = j.choices?.[0]?.message?.content
    if (typeof text !== 'string') throw new Error('openrouter: no message content')
    return text
  })
}
