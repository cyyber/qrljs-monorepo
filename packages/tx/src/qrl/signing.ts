import type { qrl } from '@theqrl/util'
import type { QRLDynamicFeeTransaction } from './dynamicFee.ts'

export interface QRLAuthValues {
  signature: Uint8Array
  publicKey: Uint8Array
  descriptor: Uint8Array
  extraParams: Uint8Array
}

export interface QRLSigner {
  chainId: bigint
  hash(tx: QRLDynamicFeeTransaction, descriptor: Uint8Array, extraParams: Uint8Array): Uint8Array
  verify(tx: QRLDynamicFeeTransaction): boolean | Promise<boolean>
  sender(tx: QRLDynamicFeeTransaction): qrl.QRLAddress | Promise<qrl.QRLAddress>
}

/** A key, a descriptor or a signature that go-qrl refuses, with the reason as its code. */
export class QRLSigningError extends Error {
  public readonly code: string

  public constructor(code: string, message: string) {
    super(message)
    this.name = 'QRLSigningError'
    this.code = code
  }
}

export function qrlSigningError(code: string, message: string): QRLSigningError {
  return new QRLSigningError(code, message)
}
