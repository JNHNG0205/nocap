// WeatherBot: sells daily forecasts for $1/job from real Open-Meteo data (PRD 7 setup).
// Team-run test agent. If the data source is down (scenario 8), it still delivers on time, but the
// delivery is an error object that fails its own output schema, so the evaluator rejects it.

export const WEATHER_API_URL = 'https://api.open-meteo.com/v1/forecast'

/** Request: what the buyer sends and commits to in specHash. */
export type WeatherRequest = { latitude: number; longitude: number; days: number }

/** The agent-context record (TRD 7.2; shape agreed with E: capabilities, outputSchema, price). */
export const weatherAgentContext = JSON.stringify({
  capabilities: ['weather.forecast'],
  description: 'Daily forecast (max/min temperature, precipitation) from open-meteo.com. NoCap demo: team-run test agent.',
  request: {
    type: 'object',
    required: ['latitude', 'longitude', 'days'],
    properties: { latitude: { type: 'number' }, longitude: { type: 'number' }, days: { type: 'integer', minimum: 1, maximum: 7 } },
  },
  outputSchema: {
    type: 'object',
    required: ['source', 'latitude', 'longitude', 'daily'],
    additionalProperties: false,
    properties: {
      source: { const: 'open-meteo.com' },
      latitude: { type: 'number' },
      longitude: { type: 'number' },
      daily: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['date', 'tMaxC', 'tMinC', 'precipMm'],
          additionalProperties: false,
          properties: {
            date: { type: 'string', format: 'date' },
            tMaxC: { type: 'number' },
            tMinC: { type: 'number' },
            precipMm: { type: 'number' },
          },
        },
      },
    },
  },
  price: { amount: '1000000', asset: 'USDC' },
})

export function parseWeatherRequest(request: string): WeatherRequest {
  const r = JSON.parse(request)
  const ok =
    typeof r.latitude === 'number' && Math.abs(r.latitude) <= 90 &&
    typeof r.longitude === 'number' && Math.abs(r.longitude) <= 180 &&
    Number.isInteger(r.days) && r.days >= 1 && r.days <= 7
  if (!ok) throw new Error('request must be {"latitude":-90..90,"longitude":-180..180,"days":1..7}')
  return { latitude: r.latitude, longitude: r.longitude, days: r.days }
}

/** Fetches the forecast. Never throws on a data-source failure: returns the error delivery instead. */
export async function produceForecast(request: string, apiUrl = WEATHER_API_URL): Promise<string> {
  const r = parseWeatherRequest(request) // invalid requests are refused, not delivered
  const url = `${apiUrl}?latitude=${r.latitude}&longitude=${r.longitude}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timezone=UTC&forecast_days=${r.days}`
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const d = (await res.json()).daily
    return JSON.stringify({
      source: 'open-meteo.com',
      latitude: r.latitude,
      longitude: r.longitude,
      daily: d.time.map((date: string, i: number) => ({
        date,
        tMaxC: d.temperature_2m_max[i],
        tMinC: d.temperature_2m_min[i],
        precipMm: d.precipitation_sum[i],
      })),
    })
  } catch (e) {
    return JSON.stringify({ error: 'data source unavailable', detail: e instanceof Error ? e.message : String(e) })
  }
}
