import { keccak_512 } from '@noble/hashes/sha3.js'

import { LOGS_BLOOM_BYTES } from './constants.ts'
import { validateBloom, zeroBloom } from './utils.ts'

import type { Log } from './log.ts'

export interface BloomBacked {
  logsBloom: Uint8Array
}

export function createLogsBloom(logs: readonly Log[]): Uint8Array {
  const bloom = zeroBloom()
  for (const log of logs) {
    addToBloom(bloom, log.address.toBytes())
    for (const topic of log.topics) {
      addToBloom(bloom, topic)
    }
  }
  return bloom
}

export function createReceiptsBloom(receipts: readonly BloomBacked[]): Uint8Array {
  return mergeBlooms(receipts.map((receipt) => receipt.logsBloom))
}

export function mergeBlooms(blooms: readonly Uint8Array[]): Uint8Array {
  const out = zeroBloom()
  for (const [index, bloom] of blooms.entries()) {
    const validated = validateBloom(`QRL bloom ${index}`, bloom)
    for (let i = 0; i < LOGS_BLOOM_BYTES; i++) {
      out[i] |= validated[i]
    }
  }
  return out
}

// go-qrl takes the three bloom bits of a value from the first six bytes of its
// Keccak-512 hash.
function addToBloom(bloom: Uint8Array, data: Uint8Array): void {
  const hash = keccak_512(data)
  setBloomBit(bloom, hash[0], hash[1])
  setBloomBit(bloom, hash[2], hash[3])
  setBloomBit(bloom, hash[4], hash[5])
}

function setBloomBit(bloom: Uint8Array, high: number, low: number): void {
  const bit = ((high << 8) | low) & 0x7ff
  const byteIndex = LOGS_BLOOM_BYTES - (bit >> 3) - 1
  bloom[byteIndex] |= 1 << (low & 0x07)
}
