import { QRLJSErrorWithoutCode, equalsBytes } from '@theqrl/util'

import { STORAGE_KEY_BYTES, STORAGE_VALUE_BYTES } from './constants.ts'

export type StorageKey = Uint8Array
export type StorageValue = Uint8Array

export function assertStorageKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array)) {
    throw QRLJSErrorWithoutCode('QRL storage key must be Uint8Array')
  }
  if (key.length !== STORAGE_KEY_BYTES) {
    throw QRLJSErrorWithoutCode(`Invalid QRL storage key length=${key.length}`)
  }
}

export function assertStorageValue(value: Uint8Array): void {
  if (!(value instanceof Uint8Array)) {
    throw QRLJSErrorWithoutCode('QRL storage value must be Uint8Array')
  }
  if (value.length !== STORAGE_VALUE_BYTES) {
    throw QRLJSErrorWithoutCode(`Invalid QRL storage value length=${value.length}`)
  }
}

export function cloneStorageValue(value: Uint8Array): Uint8Array {
  assertStorageValue(value)
  return new Uint8Array(value)
}

export function emptyStorageValue(): Uint8Array {
  return new Uint8Array(STORAGE_VALUE_BYTES)
}

export function isEmptyStorageValue(value: Uint8Array): boolean {
  assertStorageValue(value)
  return equalsBytes(value, emptyStorageValue())
}
