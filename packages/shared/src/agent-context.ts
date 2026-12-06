export type AgentContext = { capabilities: string[]; outputSchema: Record<string, unknown> }

export class AgentContextError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentContextError'
  }
}

/** TRD/spec §3.3: non-empty string[] capabilities, outputSchema is an object. Ajv compilability is checked by the evaluator. */
export function parseAgentContext(raw: string): AgentContext {
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    throw new AgentContextError('agent-context is not valid JSON')
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new AgentContextError('agent-context must be an object')
  const { capabilities, outputSchema } = v as Record<string, unknown>
  if (!Array.isArray(capabilities) || capabilities.length === 0 || !capabilities.every((c) => typeof c === 'string'))
    throw new AgentContextError('capabilities must be a non-empty string[]')
  if (typeof outputSchema !== 'object' || outputSchema === null || Array.isArray(outputSchema))
    throw new AgentContextError('outputSchema must be an object')
  return { capabilities: capabilities as string[], outputSchema: outputSchema as Record<string, unknown> }
}
