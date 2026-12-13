import type { qrl } from '@theqrl/util'
import { QRLJSErrorWithoutCode } from '@theqrl/util'

import { DYNAMIC_FEE_TX_TYPE } from './constants.ts'
import { DynamicFeeTransaction } from './dynamicFee.ts'

import type { DynamicFeeTxData } from './types.ts'
import type { SignOptions, Wallet } from './wallet.ts'

export class Transaction {
  public readonly inner: DynamicFeeTransaction

  private constructor(inner: DynamicFeeTransaction) {
    this.inner = inner
    Object.freeze(this)
  }

  static fromDynamicFee(data: DynamicFeeTxData): Transaction {
    return new Transaction(new DynamicFeeTransaction(data))
  }

  static fromSerialized(bytes: Uint8Array): Transaction {
    if (bytes[0] !== DYNAMIC_FEE_TX_TYPE) {
      throw QRLJSErrorWithoutCode(`Unsupported QRL transaction type=${bytes[0]}`)
    }
    return new Transaction(DynamicFeeTransaction.fromSerialized(bytes))
  }

  type(): number {
    return this.inner.type
  }

  chainId(): bigint {
    return this.inner.chainId
  }

  nonce(): bigint {
    return this.inner.nonce
  }

  to(): qrl.Address | undefined {
    return this.inner.to
  }

  data(): Uint8Array {
    return new Uint8Array(this.inner.data)
  }

  gasLimit(): bigint {
    return this.inner.gasLimit
  }

  gasPrice(): bigint {
    return this.inner.gasPrice()
  }

  gasTipCap(): bigint {
    return this.inner.gasTipCap
  }

  gasFeeCap(): bigint {
    return this.inner.gasFeeCap
  }

  value(): bigint {
    return this.inner.value
  }

  cost(): bigint {
    return this.inner.cost()
  }

  hash(): Uint8Array {
    return this.inner.hash()
  }

  serialize(): Uint8Array {
    return this.inner.serialize()
  }

  /**
   * The transaction signed with the keys of a seed, or with a wallet, as
   * go-qrl signs it. This one is as it was.
   */
  sign(seed: Uint8Array | Wallet, options: SignOptions = {}): Transaction {
    return new Transaction(this.inner.sign(seed, options))
  }

  isContractCreation(): boolean {
    return this.inner.isContractCreation()
  }
}
