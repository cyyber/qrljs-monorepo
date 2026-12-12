import { RLP } from '@theqrl/rlp'
import { bytesToBigInt, qrl } from '@theqrl/util'

import { qrlBlockError } from './errors.ts'
import { bigintToRLP, quantity } from './utils.ts'

import type { Input } from '@theqrl/rlp'
import type { QRLJSONHex } from './utils.ts'

const MAX_UINT64 = (1n << 64n) - 1n
const ADDRESS_BYTES = 64

/** What a unit of the amount of a withdrawal is worth: go-qrl counts it in Shor. */
export const QRL_WITHDRAWAL_AMOUNT_UNIT = 1_000_000_000n

export interface QRLWithdrawalData {
  /** The number of the withdrawal, counted by the consensus layer. */
  index: bigint
  /** The validator the withdrawal is of. */
  validatorIndex: bigint
  /** The account the withdrawal is paid to. */
  address: qrl.QRLAddress
  /** What is withdrawn, in Shor. */
  amount: bigint
}

export interface QRLWithdrawalJSON {
  index: QRLJSONHex
  validatorIndex: QRLJSONHex
  address: string
  amount: QRLJSONHex
}

/** A withdrawal of a validator, as the consensus layer puts it in a block. */
export class QRLWithdrawal {
  public readonly index: bigint
  public readonly validatorIndex: bigint
  public readonly address: qrl.QRLAddress
  public readonly amount: bigint

  public constructor(data: QRLWithdrawalData) {
    this.index = data.index
    this.validatorIndex = data.validatorIndex
    this.address = data.address
    this.amount = data.amount

    // go-qrl holds each of the three in 64 bits.
    for (const [name, value] of [
      ['index', this.index],
      ['validatorIndex', this.validatorIndex],
      ['amount', this.amount],
    ] as const) {
      if (typeof value !== 'bigint' || value < 0n || value > MAX_UINT64) {
        throw qrlBlockError(`QRL withdrawal ${name} must be an integer of 64 bits`)
      }
    }

    Object.freeze(this)
  }

  /** What the withdrawal adds to the balance of its account. */
  public value(): bigint {
    return this.amount * QRL_WITHDRAWAL_AMOUNT_UNIT
  }

  public raw(): Input[] {
    return [
      bigintToRLP(this.index),
      bigintToRLP(this.validatorIndex),
      this.address.toBytes(),
      bigintToRLP(this.amount),
    ]
  }

  public serialize(): Uint8Array {
    return RLP.encode(this.raw())
  }

  /** Reads a withdrawal from its decoded RLP, taking what go-qrl takes. */
  public static fromRaw(values: unknown): QRLWithdrawal {
    if (!Array.isArray(values) || values.length !== 4) {
      throw qrlBlockError('Invalid QRL withdrawal: expected a list of 4 fields')
    }
    const [index, validatorIndex, address, amount] = values as unknown[]
    if (!(address instanceof Uint8Array) || address.length !== ADDRESS_BYTES) {
      throw qrlBlockError('Invalid QRL withdrawal address')
    }
    return new QRLWithdrawal({
      index: integer('index', index),
      validatorIndex: integer('validatorIndex', validatorIndex),
      address: qrl.QRLAddress.fromBytes(address),
      amount: integer('amount', amount),
    })
  }

  public static fromSerialized(serialized: Uint8Array): QRLWithdrawal {
    return QRLWithdrawal.fromRaw(RLP.decode(serialized))
  }

  public toJSON(): QRLWithdrawalJSON {
    return {
      index: quantity(this.index),
      validatorIndex: quantity(this.validatorIndex),
      address: this.address.toString(),
      amount: quantity(this.amount),
    }
  }
}

// go-qrl takes an integer in its shortest form only, and these in 64 bits.
function integer(name: string, value: unknown): bigint {
  if (!(value instanceof Uint8Array)) {
    throw qrlBlockError(`Invalid QRL withdrawal ${name}`)
  }
  if (value[0] === 0) {
    throw qrlBlockError(`QRL withdrawal ${name} has leading zero bytes`)
  }
  if (value.length > 8) {
    throw qrlBlockError(`QRL withdrawal ${name} is above 64 bits`)
  }
  return bytesToBigInt(value)
}
