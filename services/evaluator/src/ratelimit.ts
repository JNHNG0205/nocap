/** Sliding-window per-IP limiter (§8.6: 30 requests a minute). Returns true if the request is allowed. */
export function createRateLimiter({ perMinute = 30, now = Date.now }: { perMinute?: number; now?: () => number } = {}) {
  const hits = new Map<string, number[]>()
  return (ip: string): boolean => {
    const t = now()
    const recent = (hits.get(ip) ?? []).filter((x) => x > t - 60_000)
    if (recent.length >= perMinute) {
      hits.set(ip, recent)
      return false
    }
    recent.push(t)
    hits.set(ip, recent)
    if (hits.size > 10_000) for (const [k, v] of hits) if (v[v.length - 1] <= t - 60_000) hits.delete(k)
    return true
  }
}
