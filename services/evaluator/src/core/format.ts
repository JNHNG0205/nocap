import { Ajv2020 } from 'ajv/dist/2020.js'
import ajvFormats from 'ajv-formats'

// CJS package under NodeNext: the plugin is the `.default` of module.exports.
const addFormats = ajvFormats.default
import { parseAgentContext } from '@nocap/shared'
import type { FormatCheck, FormatError } from '../types.js'

/** Ajv message text for these may name a deliverable key (e.g. propertyNames: "property name 'x' is invalid"). */
const INSTANCE_KEY_KEYWORDS = new Set(['propertyNames', 'additionalProperties', 'unevaluatedProperties', 'patternProperties', 'dependencies', 'dependentRequired'])

const fail = (keyword: string, message: string): FormatCheck => ({ ok: false, errors: [{ schemaPath: '', keyword, message }] })

/**
 * §3.3/§3.4. Deterministic code, not LLM. Errors keep only schemaPath (the failing rule in the seller's public schema), keyword and message.
 * instancePath is dropped because it names buyer-only deliverable keys; Ajv's `data`/`params`/`schema` are dropped too.
 * Parse errors use fixed messages. Ajv's own message is kept except for keywords whose text can embed an instance key.
 */
export function checkFormat(agentContextRaw: string, deliverable: string): FormatCheck {
  let validate
  try {
    const { outputSchema } = parseAgentContext(agentContextRaw)
    // A fresh instance per call: schemas with the same $id from different sellers must not collide.
    // strict: false tolerates vendor keywords (x-*); ajv-formats knows email, date-time, uri, ... (ruling R9).
    const ajv = new Ajv2020({ strict: false, allErrors: true, logger: false })
    addFormats(ajv)
    validate = ajv.compile(outputSchema)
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
    schemaPath: e.schemaPath,
    keyword: e.keyword,
    message: INSTANCE_KEY_KEYWORDS.has(e.keyword) ? `${e.keyword} rule failed` : (e.message ?? ''),
  }))
  return { ok: false, errors }
}
