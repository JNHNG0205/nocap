import http from 'node:http'
import type { Hex } from 'viem'
import type { Store } from './store.js'
import { checkReveal } from './core/integrity.js'
import { UNDER_EVALUATION } from './types.js'

/** §8.6: whole body ≤ 256 KiB. agentContext ≤ 64 KiB on top (a seller-controlled schema is compiled by ajv later). Both oversize cases are 400 per §8.6. */
export const MAX_BODY = 256 * 1024
export const MAX_AGENT_CONTEXT = 64 * 1024

export type ServerDeps = {
  store: Store
  chains: { chainId: bigint; escrow: Hex }[]
  limiter?: (ip: string) => boolean
  health: () => object
  /** Trust X-Forwarded-For (TRUST_PROXY=1). Default: socket address. */
  trustProxy?: boolean
}

const send = (res: http.ServerResponse, code: number, obj: object) => {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(obj))
}
const uintStr = (v: unknown): bigint | null => (typeof v === 'string' && /^\d{1,78}$/.test(v) ? BigInt(v) : null)

/** Reads the body; resolves null as soon as it exceeds MAX_BODY (caller closes the connection, no draining). */
function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const parts: Buffer[] = []
    let n = 0
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n > MAX_BODY) {
        parts.length = 0
        resolve(null)
      } else parts.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', () => resolve(null))
  })
}

/** Oversize: 400 with Connection: close, then drop the socket once the response is flushed. */
const reject = (req: http.IncomingMessage, res: http.ServerResponse) => {
  res.writeHead(400, { 'content-type': 'application/json', connection: 'close' })
  res.end(JSON.stringify({ status: 'bad-request' }), () => setTimeout(() => req.socket.destroy(), 50).unref()) // grace so the client can read the 400 (an immediate close with unread input sends RST)
}

export function createServer(deps: ServerDeps): http.Server {
  const { store, chains, limiter, health, trustProxy } = deps
  return http.createServer(async (req, res) => {
    try {
      const ip = (trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim()) || req.socket.remoteAddress || ''
      if (limiter && !limiter(ip)) return send(res, 429, { status: 'rate-limited' })

      if (req.method === 'GET' && req.url === '/health') return send(res, 200, health())
      if (req.method !== 'POST' || req.url !== '/reveal') return send(res, 404, { status: 'not-found' })

      if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return reject(req, res)
      const buf = await readBody(req)
      if (!buf) return reject(req, res)

      let b: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(buf.toString('utf8'))
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
        b = parsed as Record<string, unknown>
      } catch {
        return send(res, 400, { status: 'bad-request' })
      }

      const chainId = uintStr(b.chainId)
      const jobId = uintStr(b.jobId)
      if (chainId === null || jobId === null || typeof b.escrow !== 'string') return send(res, 400, { status: 'bad-request' })
      const escrow = b.escrow.toLowerCase() as Hex
      if (!chains.some((c) => c.chainId === chainId && c.escrow.toLowerCase() === escrow)) return send(res, 400, { status: 'bad-request' })
      if (typeof b.agentContext === 'string' && Buffer.byteLength(b.agentContext) > MAX_AGENT_CONTEXT)
        return send(res, 400, { status: 'bad-request' })

      const key = { chainId, escrow, jobId }
      const job = store.getJob(key)
      if (!job || job.state !== UNDER_EVALUATION) return send(res, 409, { status: 'not-under-evaluation' })

      const reveal = {
        request: b.request, agentContext: b.agentContext, deliverable: b.deliverable, ephPriv: b.ephPriv, nonce: b.nonce,
      } as Parameters<typeof checkReveal>[1]
      const check = checkReveal(job, reveal)
      if (!check.ok) return send(res, 422, { status: 'discarded', reason: check.reason })
      return store.putReveal(key, reveal) ? send(res, 202, { status: 'accepted' }) : send(res, 200, { status: 'duplicate' })
    } catch {
      // Never log the request: it carries plaintext and ephPriv.
      if (!res.headersSent) send(res, 500, { status: 'error' })
    }
  })
}
