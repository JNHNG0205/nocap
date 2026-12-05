import { schnorr } from '@noble/curves/secp256k1.js'
import {
  TachiClient,
  buildCallTx,
  buildDeployTx,
  evmAddressFromPubKey,
  evmTxHash,
  maxGasFeeSats,
  signEVMTx,
  MAX_GAS_PER_EVM_CALL,
  type EVMReceipt,
} from '@tachibtc/tachi-sdk-ts'
import { bytesToHex, getAddress, hexToBytes, type Hex } from 'viem'
import { serialPerKey } from './serial.js'
import { createTokenBucket } from './throttle.js'
import { TxFailedError, type ChainClient, type Log, type Receipt } from './types.js'

/**
 * The subset of @tachibtc/tachi-sdk-ts 0.3.0 we call (signatures confirmed from its dist/*.d.ts).
 * Network methods are TachiClient methods; the rest are its pure helpers.
 *
 *   evmCall(req: { from?; to?; data; gas? }): Promise<{ status: 0|1; gas_used; return_data?; logs; error? }>
 *   getEvmNonce(pubKey: string): Promise<bigint>
 *   getAddressVtxos(address: string, includeSpent?): Promise<{ pubkey; count; vtxos: { id; amount: number; spent; locked; ... }[] }>
 *   sendEvmTx(tx: EVMTx): Promise<CometRPCResponse>          // HTTP 200 even on CheckTx failure: see result.code
 *   getEvmReceipt(hash: string): Promise<EVMReceipt>         // rejects ("no evm receipt for tx") until mined
 *   getNodeInfo(): Promise<NodeInfoResponse>                 // latest_block_height; live response also has `features`
 *   buildCallTx / buildDeployTx(params): EVMTx;  signEVMTx(tx, signer): Promise<EVMTx>
 *   evmTxHash(tx): Promise<string> (no 0x);  evmAddressFromPubKey(pubKey): string (lowercase 0x)
 *
 * getEvmLogs is NOT in SDK 0.3.0. It wraps the daemon route GET /tachi_evmLogs
 * (from_height, to_height, address, topic0..topic3; at most 2000 heights per request),
 * probed against rpc-signet on 2026-12-05.
 */
export interface TachiLogRow {
  address: string
  topics: string[]
  data: string
  tx_hash: string
  height: number
  tx_index: number
  log_index: number
}
export interface TachiLogQuery { fromHeight: number; toHeight: number; address?: string; topics?: (string | null)[] }

type Sdk = TachiClient
export interface TachiSdkLike {
  evmCall: Sdk['evmCall']
  getEvmNonce: Sdk['getEvmNonce']
  getAddressVtxos: Sdk['getAddressVtxos']
  sendEvmTx: Sdk['sendEvmTx']
  getEvmReceipt: Sdk['getEvmReceipt']
  getNodeInfo: Sdk['getNodeInfo']
  getEvmLogs(q: TachiLogQuery): Promise<{ logs: TachiLogRow[] }>
  buildCallTx: typeof buildCallTx
  buildDeployTx: typeof buildDeployTx
  signEVMTx: typeof signEVMTx
  evmTxHash: typeof evmTxHash
  evmAddressFromPubKey: typeof evmAddressFromPubKey
}

const LOG_RANGE = 2000
const RECEIPT_POLL_MS = 2_000
const RECEIPT_TIMEOUT_MS = 120_000

function defaultSdk(baseUrl: string): TachiSdkLike {
  const c = new TachiClient({ baseUrl })
  return {
    evmCall: (r) => c.evmCall(r),
    getEvmNonce: (k) => c.getEvmNonce(k),
    getAddressVtxos: (a, s) => c.getAddressVtxos(a, s),
    sendEvmTx: (t) => c.sendEvmTx(t),
    getEvmReceipt: (h) => c.getEvmReceipt(h),
    getNodeInfo: () => c.getNodeInfo(),
    async getEvmLogs(q) {
      const p = new URLSearchParams({ from_height: String(q.fromHeight), to_height: String(q.toHeight) })
      if (q.address) p.set('address', q.address)
      q.topics?.forEach((t, i) => { if (t) p.set(`topic${i}`, t) })
      const res = await fetch(`${baseUrl}/tachi_evmLogs?${p}`)
      if (!res.ok) throw new Error(`GET /tachi_evmLogs failed: ${res.status} ${await res.text()}`)
      return (await res.json()) as { logs: TachiLogRow[] }
    },
    buildCallTx, buildDeployTx, signEVMTx, evmTxHash, evmAddressFromPubKey,
  }
}

const hex0x = (h: string): Hex => (h.startsWith('0x') ? h : `0x${h}`) as Hex
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function createTachiClient(opts: { baseUrl?: string; sdk?: TachiSdkLike; callsPerMinute?: number }): ChainClient {
  const baseUrl = opts.baseUrl ?? 'https://rpc-signet.tachibtc.com'
  const sdk = opts.sdk ?? defaultSdk(baseUrl)
  // evmCall is rate-limited per IP (~60/min): `call` and gas simulation share this budget.
  const take = createTokenBucket(opts.callsPerMinute ?? 50)
  // VTXOs this client has already spent: the address index can lag the receipt.
  const spentByUs = new Set<string>()

  // Our Signer is a raw secp256k1 private key and is used as-is (untweaked).
  // A key exported from a tb1p wallet would instead need the tweaked BIP-86 key,
  // since that is what owns the wallet's VTXOs; we don't use wallet keys.
  const keys = (signer: { privateKey: Hex }) => {
    const priv = hexToBytes(signer.privateKey)
    const xonly = bytesToHex(schnorr.getPublicKey(priv)).slice(2) // 32-byte x-only, no 0x
    // The tx carries only the x-only key, so msg.sender is the even-Y point's address.
    // For odd-Y keys this differs from the Ethereum (Sepolia) address of the same key.
    return { priv, xonly, address: getAddress(sdk.evmAddressFromPubKey(xonly)) }
  }

  async function evmCall(req: { from?: string; to?: string; data: string }) {
    await take()
    return sdk.evmCall(req)
  }

  async function waitReceipt(hash: string): Promise<EVMReceipt & { height?: number }> {
    for (let waited = 0; ; waited += RECEIPT_POLL_MS) {
      try {
        return await sdk.getEvmReceipt(hash)
      } catch (e) {
        if (waited >= RECEIPT_TIMEOUT_MS) throw e
        await sleep(RECEIPT_POLL_MS)
      }
    }
  }

  return {
    chainId: 1413695561n,
    name: 'tachi-signet',
    async latestBlock() {
      return BigInt((await sdk.getNodeInfo()).latest_block_height)
    },
    async getLogs(f) {
      const rows: TachiLogRow[] = []
      for (let from = f.fromBlock; from <= f.toBlock; from += BigInt(LOG_RANGE)) {
        const to = from + BigInt(LOG_RANGE - 1) < f.toBlock ? from + BigInt(LOG_RANGE - 1) : f.toBlock
        const r = await sdk.getEvmLogs({ fromHeight: Number(from), toHeight: Number(to), address: f.address, topics: f.topics })
        rows.push(...r.logs)
      }
      // log_index restarts per tx on Tachi, so order by tx_index too.
      rows.sort((a, b) => a.height - b.height || a.tx_index - b.tx_index || a.log_index - b.log_index)
      return rows.map((l): Log => ({
        address: l.address as Hex,
        topics: l.topics as Hex[],
        data: l.data as Hex,
        blockNumber: BigInt(l.height),
        txHash: hex0x(l.tx_hash),
        logIndex: l.log_index,
      }))
    },
    async call(to, data) {
      const r = await evmCall({ to, data })
      if (r.status !== 1) throw new Error(`tachi evmCall reverted: ${r.error ?? ''} ${r.return_data ?? ''}`)
      return (r.return_data ?? '0x') as Hex
    },
    send(to, data, signer) {
      const k = keys(signer)
      return serialPerKey(`tachi:${k.address}`, async () => {
        const sim = await evmCall({ from: k.address, ...(to ? { to } : {}), data })
        // A failing simulation still sends at the cap, so a real revert surfaces as
        // TxFailedError with a receipt (unused gas is refunded).
        let gasLimit = sim.status === 1 ? BigInt(Math.ceil(sim.gas_used * 1.2)) : MAX_GAS_PER_EVM_CALL
        if (gasLimit > MAX_GAS_PER_EVM_CALL) gasLimit = MAX_GAS_PER_EVM_CALL
        const gasPrice = 1n
        const fee = maxGasFeeSats({ gasLimit, gasPrice })

        const { vtxos } = await sdk.getAddressVtxos(k.xonly)
        const input = vtxos
          .filter((v) => !v.spent && !v.locked && !spentByUs.has(v.id) && BigInt(v.amount) >= fee)
          .sort((a, b) => b.amount - a.amount)[0]
        if (!input) throw new Error(`tachi: no free VTXO of at least ${fee} sats for ${k.address}`)
        const change = BigInt(input.amount) - fee

        const base = {
          inputs: [input.id],
          outputs: change > 0n ? [{ owner: k.xonly, amount: change }] : [],
          pubKey: k.xonly,
          nonce: await sdk.getEvmNonce(k.xonly),
          gasLimit,
          gasPrice,
        }
        const unsigned = to ? sdk.buildCallTx({ ...base, to, data }) : sdk.buildDeployTx({ ...base, initCode: data })
        const signed = await sdk.signEVMTx(unsigned, (h) => schnorr.sign(h, k.priv))
        const hash = await sdk.evmTxHash(signed)
        const sent = (await sdk.sendEvmTx(signed)) as { result?: { code?: number; log?: string } }
        // A non-zero code means CheckTx rejected it: nothing was applied, so there is no receipt.
        if (sent.result?.code) throw new Error(`tachi: tx ${hash} rejected: ${sent.result.log ?? ''}`)
        spentByUs.add(input.id)

        const r = await waitReceipt(hash)
        if (r.height === undefined) throw new Error(`tachi: receipt for ${hash} has no height`)
        const receipt: Receipt = {
          txHash: hex0x(hash),
          status: r.status === 1 ? 'success' : 'reverted',
          blockNumber: BigInt(r.height),
          ...(to === null && r.contract_address ? { contractAddress: getAddress(r.contract_address) } : {}),
        }
        if (receipt.status !== 'success') throw new TxFailedError(receipt)
        return receipt
      })
    },
    addressOf: (signer) => keys(signer).address,
    explorerTx: (hash) => `https://signet.tachibtcscan.com/tx/${hash.replace(/^0x/, '')}`,
  }
}
