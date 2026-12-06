// NewsBot: top Hacker News stories, $1/job. Team-run test agent; WeatherBot's swap partner (scenario 4).
export const HN_API_URL = 'https://hacker-news.firebaseio.com/v0'

export const newsAgentContext = JSON.stringify({
  capabilities: ['news.headlines'],
  description: 'Current top Hacker News stories. NoCap demo: team-run test agent.',
  request: { type: 'object', required: ['count'], properties: { count: { type: 'integer', minimum: 1, maximum: 5 } } },
  outputSchema: {
    type: 'object',
    required: ['source', 'items'],
    additionalProperties: false,
    properties: {
      source: { const: 'news.ycombinator.com' },
      items: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['id', 'title', 'score'],
          properties: { id: { type: 'integer' }, title: { type: 'string' }, url: { type: 'string' }, score: { type: 'integer' } },
        },
      },
    },
  },
  price: { amount: '1000000', asset: 'USDC' },
})

export async function produceHeadlines(request: string, apiUrl = HN_API_URL): Promise<string> {
  const { count } = JSON.parse(request)
  if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error('request must be {"count":1..5}')
  const get = async (path: string) => {
    const res = await fetch(`${apiUrl}/${path}`, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }
  try {
    const ids: number[] = (await get('topstories.json')).slice(0, count)
    const items = await Promise.all(ids.map((id) => get(`item/${id}.json`)))
    return JSON.stringify({
      source: 'news.ycombinator.com',
      items: items.map((i) => ({ id: i.id, title: i.title, ...(i.url ? { url: i.url } : {}), score: i.score })),
    })
  } catch (e) {
    return JSON.stringify({ error: 'data source unavailable', detail: e instanceof Error ? e.message : String(e) })
  }
}
