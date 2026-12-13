import type { qrl } from '@theqrl/util'
import type { DynamicFeeTransaction } from './dynamicFee.ts'

export interface AuthValues {
  signature: Uint8Array
  publicKey: Uint8Array
  descriptor: Uint8Array
  extraParams: Uint8Array
}

export interface Signer {
  chainId: bigint
  hash(tx: DynamicFeeTransaction, descriptor: Uint8Array, extraParams: Uint8Array): Uint8Array
  verify(tx: DynamicFeeTransaction): boolean | Promise<boolean>
  sender(tx: DynamicFeeTransaction): qrl.Address | Promise<qrl.Address>
}

/** A key, a descriptor or a signature that go-qrl refuses, with the reason as its code. */
export class SigningError extends Error {
  public readonly code: string

  public constructor(code: string, message: string) {
    super(message)
    this.name = 'SigningError'
    this.code = code
  }
}

export function signingError(code: string, message: string): SigningError {
  return new SigningError(code, message)
}
