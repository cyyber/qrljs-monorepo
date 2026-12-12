import { QRLJSErrorWithoutCode, qrl } from '@theqrl/util'

import { QRL_ACCESS_LIST_STORAGE_KEY_BYTES } from './constants.ts'

export interface QRLAccessTuple {
  address: qrl.QRLAddress
  storageKeys: Uint8Array[]
}

export type QRLAccessList = QRLAccessTuple[]

export function copyQRLAccessList(accessList: QRLAccessList): QRLAccessList {
  return accessList.map((tuple) => ({
    address: qrl.QRLAddress.fromBytes(tuple.address.toBytes()),
    storageKeys: tuple.storageKeys.map(copyStorageKey),
  }))
}

export function accessListToBytes(accessList: QRLAccessList): [Uint8Array, Uint8Array[]][] {
  return accessList.map((tuple) => [
    tuple.address.toBytes(),
    tuple.storageKeys.map((key) => new Uint8Array(key)),
  ])
}

export function accessListFromBytes(values: unknown[]): QRLAccessList {
  return values.map((tuple) => {
    if (!Array.isArray(tuple) || tuple.length !== 2 || !(tuple[0] instanceof Uint8Array)) {
      throw QRLJSErrorWithoutCode('Invalid QRL access tuple')
    }
    const storageKeys = tuple[1]
    if (!Array.isArray(storageKeys)) {
      throw QRLJSErrorWithoutCode('Invalid QRL access tuple storage keys')
    }
    return {
      address: qrl.QRLAddress.fromBytes(tuple[0]),
      storageKeys: storageKeys.map(copyStorageKey),
    }
  })
}

// go-qrl keys contract storage by all 512 bits of a slot.
function copyStorageKey(key: unknown): Uint8Array {
  if (!(key instanceof Uint8Array)) {
    throw QRLJSErrorWithoutCode('Invalid QRL access tuple storage key')
  }
  if (key.length !== QRL_ACCESS_LIST_STORAGE_KEY_BYTES) {
    throw QRLJSErrorWithoutCode(`Invalid QRL access tuple storage key length=${key.length}`)
  }
  return new Uint8Array(key)
}
