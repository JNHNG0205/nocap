import { createPublicClient, http } from 'viem'
import { sepolia } from 'viem/chains'
import { AGENT_TEXT_KEYS, AUDIT_TEXT_KEYS, parseAgentContext, type AgentContext } from '@nocap/shared/ens/keys'
import { readTextRecords } from '@nocap/shared/ens/text'

// Agent names to list (TRD 11): NOCAP_AGENT_NAMES, a comma-separated list of ENS names. Unset, it lists the two
// demo sellers registered under nocap.eth. Only the names are a default; every field below is read live from ENS.
const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) })

export type Agent = {
  name: string
  context: AgentContext | null
  endpointMcp: string | null
  endpointA2a: string | null
  refundTerms: string | null
  realCustomers: string | null // written only by the NoCap auditor (TRD 7.3)
  auditedProfit: string | null
  auditLink: string | null
  error?: string
}

const DEFAULT_NAMES = 'weatherbot.nocap.eth,newsbot.nocap.eth'

export const configuredNames = () =>
  (process.env.NOCAP_AGENT_NAMES ?? DEFAULT_NAMES).split(',').map((n) => n.trim()).filter(Boolean)

const KEYS = [...Object.values(AGENT_TEXT_KEYS), ...Object.values(AUDIT_TEXT_KEYS)]

export async function readAgent(name: string): Promise<Agent> {
  try {
    const r = await readTextRecords(client, name, KEYS)
    return {
      name,
      context: parseAgentContext(r[AGENT_TEXT_KEYS.context]),
      endpointMcp: r[AGENT_TEXT_KEYS.endpointMcp],
      endpointA2a: r[AGENT_TEXT_KEYS.endpointA2a],
      refundTerms: r[AGENT_TEXT_KEYS.refundTerms],
      realCustomers: r[AUDIT_TEXT_KEYS.realCustomers],
      auditedProfit: r[AUDIT_TEXT_KEYS.auditedProfit],
      auditLink: r[AUDIT_TEXT_KEYS.auditLink],
    }
  } catch (e) {
    return { name, context: null, endpointMcp: null, endpointA2a: null, refundTerms: null, realCustomers: null, auditedProfit: null, auditLink: null, error: (e as Error).message.split('\n')[0] }
  }
}
