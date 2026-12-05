/** The LLM service is down (network, 5xx, 429, timeout). Never becomes a verdict (§8.4 step 3). */
export class LlmUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'LlmUnavailableError'
  }
}

/**
 * A job's chain data is definitively unusable: its JobFunded/JobSubmitted log is not there down to the floor,
 * or the JobSubmitted ciphertextHash differs from the stored one. Re-reading can't fix it, so the watcher skips
 * the job. Any other error (RPC, network) is transient and must not be treated this way.
 */
export class JobUnreadableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JobUnreadableError'
  }
}

/** JobFunded/JobSubmitted for a job is not found in [floor, fromBlock]. */
export class JobLogNotFoundError extends JobUnreadableError {
  constructor(message: string) {
    super(message)
    this.name = 'JobLogNotFoundError'
  }
}
