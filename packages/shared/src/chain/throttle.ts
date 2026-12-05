/**
 * Token bucket: holds up to `perMinute` tokens, refills continuously at
 * `perMinute` per minute. Each returned call takes one token, waiting in FIFO
 * order when the bucket is empty.
 */
export function createTokenBucket(perMinute: number): () => Promise<void> {
  const msPerToken = 60_000 / perMinute
  let tokens = perMinute
  let last = Date.now()
  let queue: Promise<void> = Promise.resolve()
  const refill = () => {
    const now = Date.now()
    tokens = Math.min(perMinute, tokens + (now - last) / msPerToken)
    last = now
  }
  return () => {
    queue = queue.then(async () => {
      refill()
      if (tokens < 1) {
        await new Promise((r) => setTimeout(r, Math.ceil((1 - tokens) * msPerToken)))
        refill()
      }
      tokens -= 1
    })
    return queue
  }
}
