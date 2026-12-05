// Delivery storage (TRD 2, "IPFS"). Agent tools only need add/get of raw bytes.
// TODO(D): a pinning-service implementation for Sepolia/Tachi, once the team picks a service.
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
