import { describe, expect, test } from 'vitest'
import { ciphertextHash, IpfsError, type IpfsClient } from '@nocap/shared'
import { checkAvailability } from '../src/availability.js'

const blob = new Uint8Array([1, 2, 3, 4])
const hash = ciphertextHash(blob)
const ipfs = (get: IpfsClient['get']) => ({ get }) as unknown as IpfsClient

describe('checkAvailability', () => {
  test('matching bytes → ok', async () => expect(await checkAvailability(ipfs(async () => blob), 'cid', hash)).toBe('ok'))
  test('different bytes → bad immediately', async () =>
    expect(await checkAvailability(ipfs(async () => new Uint8Array([9])), 'cid', hash)).toBe('bad'))
  test('IpfsError 404 → pending', async () =>
    expect(await checkAvailability(ipfs(async () => { throw new IpfsError('nf', 404) }), 'cid', hash)).toBe('pending'))
  test('raw TypeError → pending', async () =>
    expect(await checkAvailability(ipfs(async () => { throw new TypeError('fetch failed') }), 'cid', hash)).toBe('pending'))
  test('timeout error → pending', async () =>
    expect(await checkAvailability(ipfs(async () => { throw new IpfsError('ipfs get timeout') }), 'cid', hash)).toBe('pending'))
  test('synchronous throw → pending', async () =>
    expect(await checkAvailability(ipfs(() => { throw new Error('boom') }), 'cid', hash)).toBe('pending'))
})
