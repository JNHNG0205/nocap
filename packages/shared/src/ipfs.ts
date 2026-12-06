import { CID } from 'multiformats/cid'

export class IpfsError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'IpfsError'
  }
}

export interface IpfsClient {
  putRaw(bytes: Uint8Array): Promise<string>
  get(cid: string): Promise<Uint8Array>
}

const GET_TIMEOUT_MS = 15_000

export function createIpfsClient(opts: {
  apiUrl: string
  gatewayUrl: string
  fetch?: typeof fetch
}): IpfsClient {
  const f = opts.fetch ?? fetch
  const api = opts.apiUrl.replace(/\/+$/, '')
  const gw = opts.gatewayUrl.replace(/\/+$/, '')
  return {
    async putRaw(bytes) {
      const body = new FormData()
      body.append('file', new Blob([bytes as BlobPart]))
      const res = await f(`${api}/api/v0/block/put?cid-codec=raw&mhtype=sha2-256&pin=true`, {
        method: 'POST',
        body,
      })
      if (!res.ok) throw new IpfsError(`ipfs put failed: ${res.status}`, res.status)
      const json = (await res.json()) as { Key?: string }
      if (!json.Key) throw new IpfsError('ipfs put: no Key in response')
      return json.Key
    },
    async get(cid) {
      // The CID is seller-controlled (JobSubmitted.deliveryCid): only a parsed CID goes into the URL.
      let parsed: string
      try {
        parsed = CID.parse(cid).toString()
      } catch {
        throw new IpfsError('ipfs get: invalid CID')
      }
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(new IpfsError('ipfs get timeout')), GET_TIMEOUT_MS)
      try {
        const res = await f(`${gw}/ipfs/${parsed}`, { signal: ctl.signal })
        if (!res.ok) throw new IpfsError(`ipfs get failed: ${res.status}`, res.status)
        return new Uint8Array(await res.arrayBuffer())
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
