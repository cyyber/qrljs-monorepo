import { bigIntToUnpaddedBytes, bytesToHex, hexToBytes } from '@theqrl/util'

import { HASH_BYTES, LOGS_BLOOM_BYTES, LOG_TOPIC_BYTES, ROOT_BYTES } from './constants.ts'
import { blockError } from './errors.ts'

import type { PrefixedHexString } from '@theqrl/util'

export type JSONHex = PrefixedHexString

export function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes)
}

export function copyOptionalBytes(bytes: Uint8Array | undefined): Uint8Array | undefined {
  return bytes === undefined ? undefined : copyBytes(bytes)
}

export function assertBytes(name: string, value: Uint8Array): void {
  if (!(value instanceof Uint8Array)) {
    throw blockError(`${name} must be Uint8Array`)
  }
}

export function assertByteLength(name: string, value: Uint8Array, length: number): void {
  assertBytes(name, value)
  if (value.length !== length) {
    throw blockError(`Invalid ${name} length=${value.length}`)
  }
}

export function assertNonNegativeBigInt(name: string, value: bigint): void {
  if (typeof value !== 'bigint' || value < 0n) {
    throw blockError(`${name} must be a non-negative bigint`)
  }
}

export function assertOptionalNumber(name: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw blockError(`${name} must be a non-negative safe integer`)
  }
}

export function zeroHash(): Uint8Array {
  return new Uint8Array(HASH_BYTES)
}

export function zeroRoot(): Uint8Array {
  return new Uint8Array(ROOT_BYTES)
}

/** The root of an empty trie: Keccak-512 of the RLP of an empty string. */
export function emptyRootHash(): Uint8Array {
  return hexToBytes(
    `0x${
      'a088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc6' +
      '29084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e'
    }` as PrefixedHexString,
  )
}

export function zeroBloom(): Uint8Array {
  return new Uint8Array(LOGS_BLOOM_BYTES)
}

export function validateHash(name: string, value: Uint8Array): Uint8Array {
  assertByteLength(name, value, HASH_BYTES)
  return copyBytes(value)
}

export function validateRoot(name: string, value: Uint8Array): Uint8Array {
  assertByteLength(name, value, ROOT_BYTES)
  return copyBytes(value)
}

export function validateLogTopic(name: string, value: Uint8Array): Uint8Array {
  assertByteLength(name, value, LOG_TOPIC_BYTES)
  return copyBytes(value)
}

export function validateBloom(name: string, value: Uint8Array): Uint8Array {
  assertByteLength(name, value, LOGS_BLOOM_BYTES)
  return copyBytes(value)
}

export function hex(bytes: Uint8Array): JSONHex {
  return bytesToHex(bytes)
}

export function optionalHex(bytes: Uint8Array | undefined): JSONHex | undefined {
  return bytes === undefined ? undefined : hex(bytes)
}

export function quantity(value: bigint): JSONHex {
  return `0x${value.toString(16)}` as JSONHex
}

export function optionalQuantity(value: bigint | undefined): JSONHex | undefined {
  return value === undefined ? undefined : quantity(value)
}

export function numberQuantity(value: number): JSONHex {
  return `0x${value.toString(16)}` as JSONHex
}

export function optionalNumberQuantity(value: number | undefined): JSONHex | undefined {
  return value === undefined ? undefined : numberQuantity(value)
}

export function bigintToRLP(value: bigint): Uint8Array {
  assertNonNegativeBigInt('RLP bigint', value)
  return bigIntToUnpaddedBytes(value)
}
