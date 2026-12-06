import { describe, it, expect, vi, afterEach } from 'vitest'
import { createIpfsClient, IpfsError } from '../src/ipfs.js'
import { reasonCid, reasonHash } from '../src/reason.js'

const opts = { apiUrl: 'http://api:5001/', gatewayUrl: 'http://gw:8080/' }
const CID1 = reasonCid(reasonHash(new Uint8Array([1, 2, 3])))

afterEach(() => vi.useRealTimers())

describe('ipfs client', () => {
  it('putRaw posts multipart file and returns Key', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ Key: 'bafkrabc', Size: 3 })))
    const c = createIpfsClient({ ...opts, fetch: f as unknown as typeof fetch })
    const cid = await c.putRaw(new Uint8Array([1, 2, 3]))
    expect(cid).toBe('bafkrabc')
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://api:5001/api/v0/block/put?cid-codec=raw&mhtype=sha2-256&pin=true')
    expect(init.method).toBe('POST')
    const file = (init.body as FormData).get('file') as Blob
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('get returns body bytes from gateway', async () => {
    const f = vi.fn(async () => new Response(new Uint8Array([9, 8])))
    const c = createIpfsClient({ ...opts, fetch: f as unknown as typeof fetch })
    expect(await c.get(CID1)).toEqual(new Uint8Array([9, 8]))
    expect((f.mock.calls[0] as unknown[])[0]).toBe(`http://gw:8080/ipfs/${CID1}`)
  })

  it('get rejects after 15s timeout', async () => {
    vi.useFakeTimers()
    const f = vi.fn(
      (_u: string, init: RequestInit) =>
        new Promise((_r, rej) => {
          init.signal!.addEventListener('abort', () => rej(init.signal!.reason))
        }),
    )
    const c = createIpfsClient({ ...opts, fetch: f as unknown as typeof fetch })
    const p = expect(c.get(CID1)).rejects.toBeDefined()
    await vi.advanceTimersByTimeAsync(15_000)
    await p
  })

  it('get validates the (seller-controlled) CID before building the URL', async () => {
    const f = vi.fn(async () => new Response(new Uint8Array([9])))
    const c = createIpfsClient({ ...opts, fetch: f as unknown as typeof fetch })
    for (const bad of ['x', '', '../../api/v0/shutdown', `${CID1}/../../x`, `${CID1}?a=b`, 'bafkrabc'])
      await expect(c.get(bad)).rejects.toThrow(IpfsError)
    expect(f).not.toHaveBeenCalled()
    expect(await c.get('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG')).toEqual(new Uint8Array([9])) // CIDv0 still fine
  })

  it('non-2xx throws IpfsError', async () => {
    const f = vi.fn(async () => new Response('no', { status: 500 }))
    const c = createIpfsClient({ ...opts, fetch: f as unknown as typeof fetch })
    await expect(c.get(CID1)).rejects.toBeInstanceOf(IpfsError)
    await expect(c.putRaw(new Uint8Array([1]))).rejects.toBeInstanceOf(IpfsError)
  })
})
