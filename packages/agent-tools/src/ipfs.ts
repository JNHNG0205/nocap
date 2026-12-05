// Delivery storage (TRD 2, "IPFS"). Agent tools only need add/get of raw bytes.
// Sepolia/Tachi: Pinata. Anvil and tests: the local stores below.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from 'viem'

export interface Ipfs {
  add(bytes: Uint8Array): Promise<string>
  get(cid: string): Promise<Uint8Array>
}

// Local ids are deliberately not real CIDs, so they can't be mistaken for pinned content.
const localId = (bytes: Uint8Array) => `local-sha256-${bytesToHex(sha256(bytes)).slice(2)}`

/** In-process store, for unit tests. */
export function memoryIpfs(): Ipfs {
  const store = new Map<string, Uint8Array>()
  return {
    async add(bytes) {
      const id = localId(bytes)
      store.set(id, bytes.slice())
      return id
    },
    async get(cid) {
      const b = store.get(cid)
      if (!b) throw new Error(`not found: ${cid}`)
      return b.slice()
    },
  }
}

/** Directory-backed store shared by processes on one machine (Anvil runs: sellers, buyers, stand-in evaluator). */
export function fsIpfs(dir: string): Ipfs {
  mkdirSync(dir, { recursive: true })
  return {
    async add(bytes) {
      const id = localId(bytes)
      writeFileSync(join(dir, id), bytes)
      return id
    },
    async get(cid) {
      if (!/^local-sha256-[0-9a-f]{64}$/.test(cid)) throw new Error(`not a local id: ${cid}`)
      return new Uint8Array(readFileSync(join(dir, cid)))
    },
  }
}

export type PinataOptions = {
  /** Pinata API JWT with the org:files:write scope (PINATA_JWT). */
  jwt: string
  /** The account's dedicated gateway, e.g. https://<name>.mypinata.cloud (PINATA_GATEWAY). */
  gateway: string
  /** Override for tests. */
  uploadUrl?: string
}

/**
 * Pinata v3 upload to the public IPFS network (POST /v3/files, multipart `file` + `network=public`,
 * CID in `data.cid`; checked against docs.pinata.cloud 2026-12-05). Reads go through the gateway.
 * Integrity doesn't rest on the gateway: confirm_delivery checks keccak256(bytes) against the chain.
 */
export function pinataIpfs(opts: PinataOptions): Ipfs {
  const uploadUrl = opts.uploadUrl ?? 'https://uploads.pinata.cloud/v3/files'
  const gateway = opts.gateway.replace(/\/+$/, '')
  return {
    async add(bytes) {
      const form = new FormData()
      form.append('file', new Blob([bytes.slice()], { type: 'application/octet-stream' }), 'nocap-delivery.bin')
      form.append('network', 'public')
      const res = await fetch(uploadUrl, { method: 'POST', headers: { Authorization: `Bearer ${opts.jwt}` }, body: form })
      if (!res.ok) throw new Error(`Pinata upload failed: HTTP ${res.status} ${await res.text().catch(() => '')}`)
      const cid = (await res.json())?.data?.cid
      if (typeof cid !== 'string' || !cid) throw new Error('Pinata upload: no data.cid in response')
      return cid
    },
    async get(cid) {
      if (!/^[A-Za-z0-9]+$/.test(cid)) throw new Error(`not a CID: ${cid}`)
      const res = await fetch(`${gateway}/ipfs/${cid}`, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) throw new Error(`gateway fetch ${cid} failed: HTTP ${res.status}`)
      return new Uint8Array(await res.arrayBuffer())
    },
  }
}
