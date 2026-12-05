/** Sliding-window per-IP limiter (§8.6: 30 requests a minute). Returns true if the request is allowed. */
export function createRateLimiter({ perMinute = 30, now = Date.now, maxIps = 10_000 }: { perMinute?: number; now?: () => number; maxIps?: number } = {}) {
  const hits = new Map<string, number[]>()
  let calls = 0
  const limiter = (ip: string): boolean => {
    const t = now()
    if (++calls % 1000 === 0) for (const [k, v] of hits) if (v[v.length - 1] <= t - 60_000) hits.delete(k)
    const recent = (hits.get(ip) ?? []).filter((x) => x > t - 60_000)
    if (recent.length >= perMinute) {
      hits.set(ip, recent)
      return false
    }
    recent.push(t)
    hits.delete(ip) // re-insert so Map order is least-recently-active first
    hits.set(ip, recent)
    if (hits.size > maxIps) hits.delete(hits.keys().next().value!)
    return true
  }
  return Object.assign(limiter, { size: () => hits.size })
}
