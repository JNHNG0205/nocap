import { describe, expect, test, vi } from 'vitest'
import { getAddress, type Hex } from 'viem'
import { encodeReason } from '@nocap/shared'
import { checkReveal } from '../src/core/integrity.js'
import { checkFormat } from '../src/core/format.js'
import { evaluate, rejectDecision } from '../src/core/evaluate.js'
import { LlmUnavailableError } from '../src/errors.js'
import type { Judge, JudgeResult, Reveal } from '../src/types.js'
import { AGENT_CONTEXT, DELIVERABLE, EPH_PRIV, REQUEST, makeJob } from './fixture.js'

const EVALUATOR = '0x000000000000000000000000000000000000a11c' as Hex
const CODE_REF = 'git:0123456789abcdef'

describe('checkReveal (§8.2)', () => {
  test('valid reveal → ok', () => {
    const { job, reveal } = makeJob()
    expect(checkReveal(job, reveal)).toEqual({ ok: true })
  })
  test('non-ASCII deliverable (CJK, emoji, U+2028) re-encrypts to the on-chain hash', () => {
    const { job, reveal } = makeJob('{"tempC":-3,"note":"雪 ❄️ 🌨   ü"}')
    expect(checkReveal(job, reveal)).toEqual({ ok: true })
  })
  test('wrong ephPriv → ciphertext-mismatch', () => {
    const { job, reveal } = makeJob()
    expect(checkReveal(job, { ...reveal, ephPriv: ('0x' + '44'.repeat(32)) as Hex })).toEqual({
      ok: false,
      reason: 'ciphertext-mismatch',
    })
  })
  test('different deliverable → ciphertext-mismatch', () => {
    const { job, reveal } = makeJob()
    expect(checkReveal(job, { ...reveal, deliverable: '{"tempC":22}' })).toEqual({ ok: false, reason: 'ciphertext-mismatch' })
  })
  test('wrong request → spec-hash-mismatch', () => {
    const { job, reveal } = makeJob()
    expect(checkReveal(job, { ...reveal, request: 'something else' })).toEqual({ ok: false, reason: 'spec-hash-mismatch' })
  })
  test('31-byte buyerEncKey → bad-input', () => {
    const { job, reveal } = makeJob()
    expect(checkReveal({ ...job, buyerEncKey: ('0x' + 'ab'.repeat(31)) as Hex }, reveal)).toEqual({ ok: false, reason: 'bad-input' })
  })
  test('state Completed → bad-input', () => {
    const { job, reveal } = makeJob(DELIVERABLE, { state: 4 })
    expect(checkReveal(job, reveal)).toEqual({ ok: false, reason: 'bad-input' })
  })
  test.each([
    ['ephPriv 31 bytes', { ephPriv: '0x' + '11'.repeat(31) }],
    ['ephPriv 33 bytes', { ephPriv: '0x' + '11'.repeat(33) }],
    ['ephPriv odd length', { ephPriv: '0x' + '1'.repeat(63) }],
    ['ephPriv not hex', { ephPriv: '0x' + 'zz'.repeat(32) }],
    ['ephPriv no 0x', { ephPriv: '11'.repeat(32) }],
    ['nonce 23 bytes', { nonce: '0x' + '22'.repeat(23) }],
    ['nonce missing', { nonce: undefined }],
    ['deliverable missing', { deliverable: undefined }],
    ['request is a number', { request: 5 }],
    ['agentContext null', { agentContext: null }],
  ])('malformed reveal (%s) → bad-input, no throw', (_n, patch) => {
    const { job, reveal } = makeJob()
    const bad = { ...reveal, ...patch } as unknown as Reveal
    expect(() => checkReveal(job, bad)).not.toThrow()
    expect(checkReveal(job, bad)).toEqual({ ok: false, reason: 'bad-input' })
  })
  test('null reveal → bad-input', () => {
    const { job } = makeJob()
    expect(checkReveal(job, null as unknown as Reveal)).toEqual({ ok: false, reason: 'bad-input' })
  })
})

describe('checkFormat (§3.3, §3.4)', () => {
  const ctx = (outputSchema: unknown) => JSON.stringify({ capabilities: ['x'], outputSchema })
  const tempSchema = { type: 'object', properties: { tempC: { type: 'number' } }, required: ['tempC'] }

  test('valid deliverable → ok', () => expect(checkFormat(AGENT_CONTEXT, DELIVERABLE)).toEqual({ ok: true }))
  test('type error → errors with exactly schemaPath, keyword, message (no data)', () => {
    const r = checkFormat(ctx(tempSchema), '{"tempC":"hot"}')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toEqual([{ schemaPath: '#/properties/tempC/type', keyword: 'type', message: 'must be number' }])
    for (const e of r.errors) expect(Object.keys(e).sort()).toEqual(['keyword', 'message', 'schemaPath'])
    expect(JSON.stringify(r)).not.toContain('hot')
  })
  test('buyer-only deliverable key names never appear in errors (additionalProperties, propertyNames, patternProperties)', () => {
    const key = 'alice@secret.com'
    for (const schema of [
      { type: 'object', properties: { a: { type: 'number' } }, additionalProperties: false },
      { type: 'object', propertyNames: { pattern: '^[a-z]+$' } },
      { type: 'object', unevaluatedProperties: false },
      { type: 'object', patternProperties: { '^x': { type: 'number' } }, additionalProperties: { type: 'number' } },
    ]) {
      const r = checkFormat(ctx(schema), JSON.stringify({ [key]: 'v' }))
      expect(r.ok).toBe(false)
      const out = JSON.stringify(r)
      expect(out).not.toContain('alice')
      expect(out).not.toContain('secret')
      expect(out).not.toContain('instancePath')
    }
  })
  test('allErrors: reports every failure', () => {
    const s = { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] }
    const r = checkFormat(ctx(s), '{"a":"x","b":"y"}')
    expect(r.ok === false && r.errors.length).toBe(2)
  })
  test('enum/const messages do not echo the value', () => {
    const s = { type: 'object', properties: { k: { const: 'expected' } } }
    const r = checkFormat(ctx(s), '{"k":"SECRET-VALUE"}')
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toContain('SECRET-VALUE')
  })
  test("'not json' → fail without echoing the deliverable", () => {
    const r = checkFormat(ctx(tempSchema), 'not json')
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toContain('not json')
  })
  test('draft 2020-12 keywords (prefixItems) are understood', () => {
    const s = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', prefixItems: [{ type: 'number' }] }
    expect(checkFormat(ctx(s), '[1]')).toEqual({ ok: true })
    expect(checkFormat(ctx(s), '["a"]').ok).toBe(false)
  })
  test('format "email" compiles (ajv-formats): valid accepted, invalid rejected', () => {
    const s = { type: 'object', properties: { to: { type: 'string', format: 'email' } }, required: ['to'] }
    expect(checkFormat(ctx(s), '{"to":"a@example.com"}')).toEqual({ ok: true })
    const r = checkFormat(ctx(s), '{"to":"not-an-email"}')
    expect(r).toEqual({ ok: false, errors: [{ schemaPath: '#/properties/to/format', keyword: 'format', message: 'must match format "email"' }] })
  })
  test('format "date-time" compiles and validates', () => {
    const s = { type: 'string', format: 'date-time' }
    expect(checkFormat(ctx(s), '"2026-12-05T10:00:00Z"')).toEqual({ ok: true })
    expect(checkFormat(ctx(s), '"yesterday"').ok).toBe(false)
  })
  test('vendor keyword x-foo is tolerated (strict: false)', () => {
    const s = { type: 'object', 'x-foo': { any: 1 }, properties: { a: { type: 'number', 'x-unit': 'C' } } }
    expect(checkFormat(ctx(s), '{"a":1}')).toEqual({ ok: true })
    expect(checkFormat(ctx(s), '{"a":"x"}').ok).toBe(false)
  })
  test('uncompilable outputSchema → fail, no throw', () => {
    const r = checkFormat(ctx({ type: 'nope' }), '{}')
    expect(r.ok).toBe(false)
  })
  test('invalid agent-context → fail, no throw', () => {
    expect(checkFormat('{"capabilities":[]}', '{}').ok).toBe(false)
    expect(checkFormat('garbage', '{}').ok).toBe(false)
  })
})

const judgeResult = (verdict: JudgeResult['verdict']): JudgeResult => ({
  verdict,
  reason: `judged ${verdict}`,
  raw: `{"verdict":"${verdict}","reason":"judged ${verdict}"}`,
  model: 'claude-haiku-5-5',
  promptVersion: ('0x' + 'ab'.repeat(32)) as Hex,
})
const spyJudge = (verdict: JudgeResult['verdict']) => vi.fn<Judge>(async () => judgeResult(verdict))

describe('evaluate (§8.4)', () => {
  test('format fail → reject FORMAT, judge never called', async () => {
    const { job, reveal } = makeJob('{"tempC":"hot"}')
    const judge = spyJudge('pass')
    const d = await evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, judge)
    expect(judge).not.toHaveBeenCalled()
    expect(d.outcome).toBe('reject')
    expect(d.reason.verdict).toBe('reject')
    expect(d.reason.rejectCode).toBe('FORMAT')
    expect(d.reason.checks.format).toEqual({
      ok: false,
      errors: [{ schemaPath: '#/properties/tempC/type', keyword: 'type', message: 'must be number' }],
    })
    expect(d.reason.checks.relevance).toBeNull()
  })
  test('judge pass → complete, full reason doc', async () => {
    const { job, reveal } = makeJob()
    const judge = spyJudge('pass')
    const d = await evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, judge)
    expect(judge).toHaveBeenCalledWith(REQUEST, DELIVERABLE)
    expect(d).toEqual({
      outcome: 'complete',
      reason: {
        version: 'nocap-reason-v1',
        chainId: '11155111',
        escrow: getAddress(job.escrow),
        jobId: '7',
        evaluator: EVALUATOR,
        code: CODE_REF,
        verdict: 'complete',
        rejectCode: null,
        checks: {
          availability: { ok: true, cid: job.deliveryCid, ciphertextHash: job.ciphertextHash },
          integrity: { ok: true, specHash: job.specHash, ciphertextHash: job.ciphertextHash },
          format: { ok: true, errors: [] },
          relevance: judgeResult('pass'),
        },
      },
    })
  })
  test('judge fail → RELEVANCE_FAIL', async () => {
    const { job, reveal } = makeJob()
    const d = await evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, spyJudge('fail'))
    expect([d.outcome, d.reason.rejectCode]).toEqual(['reject', 'RELEVANCE_FAIL'])
  })
  test('judge unsure → RELEVANCE_UNSURE', async () => {
    const { job, reveal } = makeJob()
    const d = await evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, spyJudge('unsure'))
    expect([d.outcome, d.reason.rejectCode]).toEqual(['reject', 'RELEVANCE_UNSURE'])
  })
  test('judge throws LlmUnavailableError → evaluate rejects with it (no verdict)', async () => {
    const { job, reveal } = makeJob()
    const err = new LlmUnavailableError('529 overloaded')
    const judge = vi.fn<Judge>(async () => {
      throw err
    })
    await expect(evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, judge)).rejects.toBe(err)
  })
  test('unexpected judge verdict is recorded as unsure → RELEVANCE_UNSURE', async () => {
    const { job, reveal } = makeJob()
    const judge = vi.fn<Judge>(async () => ({ ...judgeResult('pass'), verdict: 'maybe' as JudgeResult['verdict'] }))
    const d = await evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, judge)
    expect([d.outcome, d.reason.rejectCode, d.reason.checks.relevance?.verdict]).toEqual(['reject', 'RELEVANCE_UNSURE', 'unsure'])
  })
  test('reason escrow is checksummed even for a lowercase job escrow', async () => {
    const { job, reveal } = makeJob()
    expect(job.escrow).toBe(job.escrow.toLowerCase())
    const d = await evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, spyJudge('pass'))
    expect(d.reason.escrow).toBe('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed')
    expect(d.reason.escrow).toBe(getAddress(job.escrow))
  })
  test('invalid reveal → throws (never a verdict from a junk reveal)', async () => {
    const { job, reveal } = makeJob()
    const judge = spyJudge('pass')
    await expect(
      evaluate({ job, reveal: { ...reveal, request: 'tampered' }, evaluator: EVALUATOR, codeRef: CODE_REF }, judge),
    ).rejects.toThrow(/spec-hash-mismatch/)
    expect(judge).not.toHaveBeenCalled()
  })
  test('reason has no plaintext', async () => {
    for (const v of ['pass', 'fail', 'unsure'] as const) {
      const { job, reveal } = makeJob()
      const d = await evaluate({ job, reveal, evaluator: EVALUATOR, codeRef: CODE_REF }, spyJudge(v))
      const text = new TextDecoder().decode(encodeReason(d.reason))
      expect(text).not.toContain(DELIVERABLE)
      expect(text).not.toContain('東京')
      expect(text).not.toContain(REQUEST)
      expect(text).not.toContain(EPH_PRIV.slice(2))
      expect(text).not.toContain(reveal.nonce.slice(2))
    }
  })
})

describe('rejectDecision', () => {
  test("'NO_VALID_REVEAL' has integrity, format and relevance all null", () => {
    const { job } = makeJob()
    const d = rejectDecision('NO_VALID_REVEAL', { job, evaluator: EVALUATOR, codeRef: CODE_REF, availability: 'pending' })
    expect(d.outcome).toBe('reject')
    expect(d.reason.rejectCode).toBe('NO_VALID_REVEAL')
    expect(d.reason.code).toBe(CODE_REF)
    expect(d.reason.checks.integrity).toBeNull()
    expect(d.reason.checks.format).toBeNull()
    expect(d.reason.checks.relevance).toBeNull()
    expect(() => encodeReason(d.reason)).not.toThrow()
  })
  test.each([
    ['pending', false],
    ['ok', true],
    ['bad', false],
  ] as const)("'NO_VALID_REVEAL' with availability %s → availability.ok %s", (availability, ok) => {
    const { job } = makeJob()
    const d = rejectDecision('NO_VALID_REVEAL', { job, evaluator: EVALUATOR, codeRef: CODE_REF, availability })
    expect(d.reason.checks.availability).toEqual({ ok, cid: job.deliveryCid, ciphertextHash: job.ciphertextHash })
  })
  test("'UNAVAILABLE' marks availability not ok", () => {
    const { job } = makeJob()
    const d = rejectDecision('UNAVAILABLE', { job, evaluator: EVALUATOR, codeRef: CODE_REF, availability: 'bad' })
    expect(d.reason.checks.availability).toEqual({ ok: false, cid: job.deliveryCid, ciphertextHash: job.ciphertextHash })
  })
})
