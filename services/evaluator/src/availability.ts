import { ciphertextHash, type Hex, type IpfsClient } from '@nocap/shared'
import type { Availability } from './types.js'

/**
 * Spec 1.3 step 1. Any fetch failure (IpfsError, raw TypeError, timeout) is 'pending';
 * only fetched bytes with a different hash are 'bad' (content-addressed, so final).
 */
export async function checkAvailability(ipfs: IpfsClient, cid: string, expectedHash: Hex): Promise<Availability> {
  let blob: Uint8Array
  try {
    blob = await ipfs.get(cid)
  } catch {
    return 'pending'
  }
  return ciphertextHash(blob).toLowerCase() === expectedHash.toLowerCase() ? 'ok' : 'bad'
}
