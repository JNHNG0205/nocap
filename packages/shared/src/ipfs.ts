import { CID } from 'multiformats/cid'
import * as raw from 'multiformats/codecs/raw'
import { sha256 } from 'multiformats/hashes/sha2'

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

const PINATA_UPLOAD = 'https://uploads.pinata.cloud/v3/files'

/** CIDv1, raw codec, sha2-256: the CID every delivery and reason.json is addressed by. */
export const rawCid = async (bytes: Uint8Array): Promise<string> =>
  CID.create(1, raw.code, await sha256.digest(bytes)).toString()

/**
 * Pins with a Kubo RPC API (`apiUrl`) or, when `pinataJwt` is set, with Pinata's v3 upload API.
 * Pinata's default `v1` profile uses raw leaves, so a blob under one 256 KiB chunk gets exactly the
 * raw CID; anything else is refused rather than recorded under a CID nobody else can recompute.
 * `gatewayUrl` may be a bare host (Pinata shows its dedicated gateway that way).
 */
export function createIpfsClient(opts: {
  apiUrl?: string
  pinataJwt?: string
  gatewayUrl: string
  fetch?: typeof fetch
}): IpfsClient {
  const f = opts.fetch ?? fetch
  const api = (opts.apiUrl ?? '').replace(/\/+$/, '')
  const gw = (/^https?:\/\//.test(opts.gatewayUrl) ? opts.gatewayUrl : `https://${opts.gatewayUrl}`).replace(/\/+$/, '')
  if (!opts.pinataJwt && !api) throw new Error('createIpfsClient: apiUrl or pinataJwt is required')
  return {
    async putRaw(bytes) {
      if (opts.pinataJwt) {
        const body = new FormData()
        body.append('file', new Blob([bytes as BlobPart]), 'blob.bin')
        body.append('network', 'public')
        const res = await f(PINATA_UPLOAD, { method: 'POST', headers: { Authorization: `Bearer ${opts.pinataJwt}` }, body })
        if (!res.ok) throw new IpfsError(`pinata upload failed: ${res.status}`, res.status)
        const cid = ((await res.json()) as { data?: { cid?: string } }).data?.cid
        if (!cid) throw new IpfsError('pinata upload: no cid in response')
        const want = await rawCid(bytes)
        if (cid !== want) throw new IpfsError(`pinata returned ${cid}, expected raw CID ${want}`)
        return cid
      }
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
