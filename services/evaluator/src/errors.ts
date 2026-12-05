/** The LLM service is down (network, 5xx, 429, timeout). Never becomes a verdict (§8.4 step 3). */
export class LlmUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'LlmUnavailableError'
  }
}
