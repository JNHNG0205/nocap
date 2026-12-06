const tails = new Map<string, Promise<unknown>>()

/** Runs `fn` after every earlier call with the same key has settled (FIFO per key). */
export function serialPerKey<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve()
  const run = prev.then(fn)
  const tail = run.catch(() => {})
  tails.set(key, tail)
  void tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
  return run
}
