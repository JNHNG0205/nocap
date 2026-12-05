import { Ajv2020 } from 'ajv/dist/2020.js'
import { parseAgentContext } from '@nocap/shared'
import type { FormatCheck, FormatError } from '../types.js'

const fail = (keyword: string, message: string): FormatCheck => ({ ok: false, errors: [{ instancePath: '', keyword, message }] })

/**
 * §3.3/§3.4. Deterministic code, not LLM. Errors keep only instancePath, keyword and message;
 * Ajv's `data`/`params`/`schema` are dropped, and parse errors use fixed messages, so no plaintext leaks.
 */
export function checkFormat(agentContextRaw: string, deliverable: string): FormatCheck {
  let validate
  try {
    const { outputSchema } = parseAgentContext(agentContextRaw)
    // A fresh instance per call: schemas with the same $id from different sellers must not collide.
    validate = new Ajv2020({ allErrors: true, logger: false }).compile(outputSchema)
  } catch {
    return fail('agentContext', 'agent-context outputSchema is invalid or does not compile')
  }
  let data: unknown
  try {
    data = JSON.parse(deliverable)
  } catch {
    return fail('json', 'deliverable is not valid JSON')
  }
  if (validate(data)) return { ok: true }
  const errors: FormatError[] = (validate.errors ?? []).map((e) => ({
    instancePath: e.instancePath,
    keyword: e.keyword,
    message: e.message ?? '',
  }))
  return { ok: false, errors }
}
