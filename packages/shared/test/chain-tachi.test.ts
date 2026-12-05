import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAddress, numberToHex, type Hex } from 'viem'
import { privateKeyToAddress } from 'viem/accounts'
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js'
import * as real from '@tachibtc/tachi-sdk-ts'
import { createTachiClient, createTokenBucket, TxFailedError, type TachiSdkLike } from '../src/index.js'

const KEY_A: Hex = '0x0000000000000000000000000000000000000000000000000000000000000001'
const KEY_B: Hex = '0x0000000000000000000000000000000000000000000000000000000000000002'
const TO: Hex = '0x00000000000000000000000000000000000000aa'

type Receipt = Awaited<ReturnType<TachiSdkLike['getEvmReceipt']>>

/** Real pure helpers, fake network. `receipt` decides what each tx hash's receipt is. */
function fakeSdk(over: Partial<TachiSdkLike> = {}): TachiSdkLike & { events: string[] } {
  const events: string[] = []
  let vtxo = 0
  const sdk: TachiSdkLike & { events: string[] } = {
    events,
    buildCallTx: (p) => { events.push(`build:${p.pubKey as string}`); return real.buildCallTx(p) },
    buildDeployTx: real.buildDeployTx,
    signEVMTx: real.signEVMTx,
    evmTxHash: real.evmTxHash,
    evmAddressFromPubKey: real.evmAddressFromPubKey,
    evmCall: async () => ({ status: 1, gas_used: 50_000, logs: [], return_data: '0x' }),
    getEvmNonce: async () => 0n,
    getAddressVtxos: async (owner) => ({
      pubkey: owner,
      count: 1,
      vtxos: [{ id: (++vtxo).toString(16).padStart(64, '0'), owner, amount: 10_000, script: '', height: 1, spent: false, locked: false }],
    }),
    sendEvmTx: async () => ({ id: 1, jsonrpc: '2.0', result: { code: 0, log: '' } }),
    getEvmReceipt: async () => ({ status: 1, gas_used: 1, logs: [], height: 7 }) as Receipt,
    getNodeInfo: async () => ({ latest_block_height: 42 }) as Awaited<ReturnType<TachiSdkLike['getNodeInfo']>>,
    getEvmLogs: async (q) => ({ logs: [], scanned_to: q.toHeight, truncated: false }),
    ...over,
  }
  return sdk
}

afterEach(() => { vi.useRealTimers() })

describe('tachi ChainClient', () => {
  it('has the Tachi chain id, name and explorer', () => {
    const c = createTachiClient({ baseUrl: 'http://x', sdk: fakeSdk() })
    expect(c.chainId).toBe(1413695561n)
    expect(c.name).toBe('tachi-signet')
    expect(c.explorerTx('0xabc')).toBe('https://signet.tachibtcscan.com/tx/abc')
  })

  it('serializes sends per signer; different signers overlap', async () => {
    const releases: (() => void)[] = []
    const sdk = fakeSdk({
      getEvmReceipt: () => new Promise<Receipt>((res) => {
        releases.push(() => res({ status: 1, gas_used: 1, logs: [], height: 7 } as Receipt))
      }),
    })
    const c = createTachiClient({ baseUrl: 'http://x', sdk })
    const s1 = c.send(TO, '0x01', { privateKey: KEY_A })
    const s2 = c.send(TO, '0x02', { privateKey: KEY_A })
    await vi.waitFor(() => expect(releases.length).toBe(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(sdk.events.length).toBe(1) // second same-signer build waits for the first receipt
    const s3 = c.send(TO, '0x03', { privateKey: KEY_B })
    await vi.waitFor(() => expect(releases.length).toBe(2)) // other signer overlaps
    expect(sdk.events.length).toBe(2)
    releases[0]!()
    await s1
    await vi.waitFor(() => expect(releases.length).toBe(3))
    expect(sdk.events.length).toBe(3)
    releases[1]!(); releases[2]!()
    await Promise.all([s2, s3])
  })

  it('sizes gas at ceil(gas_used * 1.2), capped at 1_000_000, gasPrice 1', async () => {
    const seen: bigint[] = []
    for (const used of [900_000, 100_000]) {
      const sdk = fakeSdk({ evmCall: async () => ({ status: 1, gas_used: used, logs: [] }) })
      const build = sdk.buildCallTx
      sdk.buildCallTx = (p) => { seen.push(p.gasLimit); expect(p.gasPrice).toBe(1n); return build(p) }
      await createTachiClient({ baseUrl: 'http://x', sdk }).send(TO, '0x', { privateKey: KEY_A })
    }
    expect(seen).toEqual([1_000_000n, 120_000n])
  })

  it('throws TxFailedError on receipt status 0 even when broadcast returned code 0', async () => {
    const sdk = fakeSdk({ getEvmReceipt: async () => ({ status: 0, gas_used: 1, logs: [], error: 'revert', height: 9 }) as Receipt })
    const c = createTachiClient({ baseUrl: 'http://x', sdk })
    const err = await c.send(TO, '0x', { privateKey: KEY_A }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TxFailedError)
    expect((err as TxFailedError).receipt.status).toBe('reverted')
    expect((err as TxFailedError).receipt.blockNumber).toBe(9n)
  })

  it('polls for the receipt every 2 s until it appears', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    let calls = 0
    const sdk = fakeSdk({
      getEvmReceipt: async () => {
        if (++calls < 3) throw new Error('no evm receipt for tx')
        return { status: 1, gas_used: 1, logs: [], height: 11, contract_address: '0x00000000000000000000000000000000000000bb' } as Receipt
      },
    })
    const p = createTachiClient({ baseUrl: 'http://x', sdk }).send(null, '0x6000', { privateKey: KEY_A })
    for (let i = 0; i < 100 && calls < 3; i++) {
      await new Promise((r) => setImmediate(r)) // let real async signing/hashing run
      await vi.advanceTimersByTimeAsync(calls ? 2_000 : 0)
    }
    const r = await p
    expect(calls).toBe(3)
    expect(r).toMatchObject({ status: 'success', blockNumber: 11n, contractAddress: getAddress('0x00000000000000000000000000000000000000bb') })
  })

  it('does not reuse a VTXO it already spent', async () => {
    const used: string[] = []
    const vtxo = (id: string) => ({ id, owner: '', amount: 10_000, script: '', height: 1, spent: false, locked: false })
    const sdk = fakeSdk({ getAddressVtxos: async (o) => ({ pubkey: o, count: 2, vtxos: [vtxo('aa'.repeat(32)), vtxo('bb'.repeat(32))] }) })
    const build = sdk.buildCallTx
    sdk.buildCallTx = (p) => { used.push(p.inputs.map((i) => i as string).join()); return build(p) }
    const c = createTachiClient({ baseUrl: 'http://x', sdk })
    await c.send(TO, '0x', { privateKey: KEY_A })
    await c.send(TO, '0x', { privateKey: KEY_A })
    expect(new Set(used).size).toBe(2)
  })

  it('throttles call() to callsPerMinute', async () => {
    vi.useFakeTimers()
    const c = createTachiClient({ baseUrl: 'http://x', sdk: fakeSdk(), callsPerMinute: 50 })
    let done = 0
    const ps = Array.from({ length: 51 }, () => c.call(TO, '0x').then(() => { done++ }))
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(50)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(done).toBe(50)
    await vi.advanceTimersByTimeAsync(1) // the first call is now 60 s old
    expect(done).toBe(51)
    await Promise.all(ps)
  })

  it('limiter allows at most perMinute takes in any 60 s window', async () => {
    vi.useFakeTimers()
    const take = createTokenBucket(50)
    await take() // t = 0
    await vi.advanceTimersByTimeAsync(30_000)
    for (let i = 0; i < 49; i++) await take() // t = 30 s
    let ok51 = false
    let ok52 = false
    void take().then(() => { ok51 = true })
    void take().then(() => { ok52 = true })
    await vi.advanceTimersByTimeAsync(29_999)
    expect(ok51).toBe(false)
    await vi.advanceTimersByTimeAsync(1) // t = 60 s: the first take is 60 s old
    expect(ok51).toBe(true)
    expect(ok52).toBe(false) // the next slot frees only when the t = 30 s takes are 60 s old
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ok52).toBe(true)
  })

  it('addressOf uses the even-Y x-only lift, which differs from viem for odd-Y keys', () => {
    let k = 1n
    let priv: Hex
    for (;; k++) {
      priv = numberToHex(k, { size: 32 })
      if (secp256k1.getPublicKey(Buffer.from(priv.slice(2), 'hex'), true)[0] === 0x03) break
    }
    const xonly = Buffer.from(schnorr.getPublicKey(Buffer.from(priv.slice(2), 'hex'))).toString('hex')
    const c = createTachiClient({ baseUrl: 'http://x', sdk: fakeSdk() })
    const addr = c.addressOf({ privateKey: priv })
    expect(addr).toBe(getAddress(real.evmAddressFromPubKey(xonly)))
    expect(addr).not.toBe(privateKeyToAddress(priv))
  })

  const row = (height: number, tx_index: number, log_index: number) => ({
    address: TO, topics: ['0x' + '11'.repeat(32)], data: '0x', tx_hash: 'cd'.repeat(32), height, tx_index, log_index,
  })
  const page = (q: { toHeight: number }, logs: ReturnType<typeof row>[]) => ({ logs, scanned_to: q.toHeight, truncated: false })

  it('normalizes getEvmLogs rows to Log, sorted, chunked by 2000 heights', async () => {
    const queries: { fromHeight: number; toHeight: number }[] = []
    const sdk = fakeSdk({
      getEvmLogs: async (q) => {
        queries.push({ fromHeight: q.fromHeight, toHeight: q.toHeight })
        return page(q, q.fromHeight === 1 ? [row(5, 1, 0), row(5, 0, 1), row(3, 0, 0)] : [row(2500, 0, 0)])
      },
    })
    const logs = await createTachiClient({ baseUrl: 'http://x', sdk }).getLogs({ address: TO, fromBlock: 1n, toBlock: 3000n })
    expect(queries).toEqual([{ fromHeight: 1, toHeight: 2000 }, { fromHeight: 2001, toHeight: 3000 }])
    // logIndex = tx_index * 2**16 + log_index
    expect(logs.map((l) => [l.blockNumber, l.logIndex])).toEqual([[3n, 0], [5n, 1], [5n, 65_536], [2500n, 0]])
    expect(logs[0]).toEqual({ address: TO, topics: ['0x' + '11'.repeat(32)], data: '0x', blockNumber: 3n, txHash: '0x' + 'cd'.repeat(32), logIndex: 0 })
  })

  it('gives two txs in one block, both log_index 0, distinct ordered logIndex', async () => {
    const sdk = fakeSdk({ getEvmLogs: async (q) => page(q, [row(8, 2, 0), row(8, 0, 0)]) })
    const logs = await createTachiClient({ baseUrl: 'http://x', sdk }).getLogs({ address: TO, fromBlock: 1n, toBlock: 10n })
    expect(logs.map((l) => l.logIndex)).toEqual([0, 2 * 65_536])
  })

  it('throws on log_index >= 2**16', async () => {
    const sdk = fakeSdk({ getEvmLogs: async (q) => page(q, [row(8, 0, 65_536)]) })
    await expect(createTachiClient({ baseUrl: 'http://x', sdk }).getLogs({ address: TO, fromBlock: 1n, toBlock: 10n })).rejects.toThrow(/log_index/)
  })

  it('continues a truncated page from scanned_to + 1', async () => {
    const queries: [number, number][] = []
    const sdk = fakeSdk({
      getEvmLogs: async (q) => {
        queries.push([q.fromHeight, q.toHeight])
        return q.fromHeight === 1
          ? { logs: [row(3, 0, 0)], scanned_to: 400, truncated: true }
          : page(q, [row(900, 0, 0)])
      },
    })
    const logs = await createTachiClient({ baseUrl: 'http://x', sdk }).getLogs({ address: TO, fromBlock: 1n, toBlock: 1000n })
    expect(queries).toEqual([[1, 1000], [401, 1000]])
    expect(logs.map((l) => l.blockNumber)).toEqual([3n, 900n])
  })

  it('throws when a truncated page does not advance', async () => {
    const sdk = fakeSdk({ getEvmLogs: async () => ({ logs: [], scanned_to: 0, truncated: true }) })
    await expect(createTachiClient({ baseUrl: 'http://x', sdk }).getLogs({ address: TO, fromBlock: 1n, toBlock: 1000n })).rejects.toThrow(/without advancing/)
  })

  it('routes log pages through the throttle', async () => {
    vi.useFakeTimers()
    let calls = 0
    const sdk = fakeSdk({ getEvmLogs: async (q) => { calls++; return page(q, []) } })
    const c = createTachiClient({ baseUrl: 'http://x', sdk, callsPerMinute: 2 })
    let done = false
    void c.getLogs({ address: TO, fromBlock: 1n, toBlock: 6000n }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toBe(3)
    expect(done).toBe(true)
  })

  it('throws at once when sendEvmTx resolves without a result or with an error', async () => {
    for (const bad of [{ id: 1, jsonrpc: '2.0' }, { id: 1, jsonrpc: '2.0', result: { code: 0 }, error: { message: 'x' } }]) {
      let polled = false
      const sdk = fakeSdk({
        sendEvmTx: async () => bad as never,
        getEvmReceipt: async () => { polled = true; return { status: 1, gas_used: 1, logs: [], height: 1 } as Receipt },
      })
      await expect(createTachiClient({ baseUrl: 'http://x', sdk }).send(TO, '0x', { privateKey: KEY_B })).rejects.toThrow(/rejected/)
      expect(polled).toBe(false)
    }
  })

  it('names the tx hash when no receipt appears within 120 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const sdk = fakeSdk({ getEvmReceipt: async () => { throw new Error('no evm receipt for tx') } })
    let err: unknown
    const p = createTachiClient({ baseUrl: 'http://x', sdk }).send(TO, '0x', { privateKey: KEY_B }).catch((e: unknown) => { err = e })
    for (let i = 0; i < 200 && !err; i++) {
      await new Promise((r) => setImmediate(r))
      await vi.advanceTimersByTimeAsync(2_000)
    }
    await p
    expect(String(err)).toMatch(/tachi: no receipt for [0-9a-f]{64} after 120s/)
  })

  it('latestBlock is the node height', async () => {
    expect(await createTachiClient({ baseUrl: 'http://x', sdk: fakeSdk() }).latestBlock()).toBe(42n)
  })
})

describe.skipIf(process.env.TACHI_SMOKE !== '1')('tachi live smoke', () => {
  it('reads height and the evm feature from rpc-signet', async () => {
    const c = createTachiClient({})
    expect(await c.latestBlock()).toBeGreaterThan(0n)
    const info = (await new real.TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' }).getNodeInfo()) as unknown as { features: { name: string; active: boolean }[] }
    expect(info.features.find((f) => f.name === 'evm')?.active).toBe(true)
  }, 30_000)

  it('reads real logs through /tachi_evmLogs', async () => {
    // Token contract with Approval/Transfer logs around height 2085072 (seen 2026-12-05).
    const logs = await createTachiClient({}).getLogs({ address: '0xd8e19b5628f827f20e3edcfbed47ddc9223d9f0f', fromBlock: 2085000n, toBlock: 2085100n })
    expect(logs.length).toBeGreaterThan(0)
    expect(logs[0]!.txHash).toMatch(/^0x[0-9a-f]{64}$/)
  }, 30_000)
})
