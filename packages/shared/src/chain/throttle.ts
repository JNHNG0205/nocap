/**
 * Sliding-window limiter: at most `perMinute` takes in any 60 s window. Each
 * returned call takes one slot, waiting in FIFO order until the oldest of the
 * last `perMinute` takes is 60 s old.
 */
export function createTokenBucket(perMinute: number): () => Promise<void> {
  const stamps: number[] = [] // times of the last `perMinute` takes, oldest first
  let queue: Promise<void> = Promise.resolve()
  return () => {
    queue = queue.then(async () => {
      if (stamps.length >= perMinute) {
        const wait = stamps[0]! + 60_000 - Date.now()
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        stamps.shift()
      }
      stamps.push(Date.now())
    })
    return queue
  }
}
