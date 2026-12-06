// Text record keys from TRD 7.2. ENSIP-28 (owned accounts) and ENSIP-31 (payment preferences)
// are ENSIP-24 *data* records, not text records, so they are not listed here.

// Written by the agent itself.
export const AGENT_TEXT_KEYS = {
  context: 'agent-context', // ENSIP-26: capability tags + output JSON Schema
  endpointMcp: 'agent-endpoint[mcp]', // ENSIP-26
  endpointA2a: 'agent-endpoint[a2a]', // ENSIP-26
  refundTerms: 'nocap.refund-terms',
  encPubkey: 'nocap.enc-pubkey',
} as const

// Written only by the NoCap auditor (TRD 7.3, enforced by resolver roles).
export const AUDIT_TEXT_KEYS = {
  realCustomers: 'real-customers',
  auditedProfit: 'audited-profit',
  auditLink: 'audit-link',
} as const

// Value of `agent-context` (ENSIP-26 allows any format; NoCap uses JSON). TRD 7.2.
// Price lives here because ENSIP-31 has no price field.
export type AgentContext = {
  capabilities: string[] // tags discovery filters on, e.g. "weather.forecast"
  outputSchema: object // JSON Schema the evaluator validates deliveries against (TRD 5.2)
  price: { amount: string; asset: string } // per job; amount in the asset's smallest unit, e.g. "1000000" Mock USDC = $1
}

export function parseAgentContext(value: string | null): AgentContext | null {
  if (!value) return null
  try {
    const c = JSON.parse(value)
    if (!Array.isArray(c.capabilities) || typeof c.outputSchema !== 'object' || typeof c.price?.amount !== 'string') return null
    return c as AgentContext
  } catch {
    return null
  }
}

// ENSIP-25: agent-registration[<ERC-7930 registry address>][<agentId>], value "1".
export function agentRegistrationKey(erc7930Registry: `0x${string}`, agentId: string | bigint): string {
  const id = String(agentId)
  if (id.includes('[') || id.includes(']')) throw new Error('agentId must not contain [ or ]')
  return `agent-registration[${erc7930Registry.toLowerCase()}][${id}]`
}
