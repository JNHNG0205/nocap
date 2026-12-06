// The 3 seed-list sellers (TRD 6.4). Team-run test agents with small deterministic services,
// $1/job. They exist so buyers can build the purchase history that TRD 6.5 step 4 checks.
import { createHash } from 'node:crypto'

const textRequest = { type: 'object', required: ['text'], properties: { text: { type: 'string', maxLength: 10000 } } }

function seedSeller(capability: string, description: string, outputSchema: object, run: (text: string) => object) {
  return {
    agentContext: JSON.stringify({
      capabilities: [capability],
      description: `${description} NoCap demo: team-run test agent (seed-list seller).`,
      request: textRequest,
      outputSchema,
      price: { amount: '1000000', asset: 'USDC' },
    }),
    produce: async (request: string) => {
      const { text } = JSON.parse(request)
      if (typeof text !== 'string' || text.length > 10000) throw new Error('request must be {"text": string}')
      return JSON.stringify(run(text))
    },
  }
}

export const seedSellers = {
  'seed-1': seedSeller(
    'text.wordcount', 'Counts words and characters.',
    { type: 'object', required: ['words', 'chars'], properties: { words: { type: 'integer' }, chars: { type: 'integer' } } },
    (t) => ({ words: t.split(/\s+/).filter(Boolean).length, chars: [...t].length }),
  ),
  'seed-2': seedSeller(
    'hash.sha256', 'SHA-256 of the UTF-8 text.',
    { type: 'object', required: ['sha256'], properties: { sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } } },
    (t) => ({ sha256: createHash('sha256').update(t, 'utf8').digest('hex') }),
  ),
  'seed-3': seedSeller(
    'text.reverse', 'Reverses the text by Unicode code point.',
    { type: 'object', required: ['reversed'], properties: { reversed: { type: 'string' } } },
    (t) => ({ reversed: [...t].reverse().join('') }),
  ),
} as const
