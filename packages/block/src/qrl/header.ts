import { keccak_512 } from '@noble/hashes/sha3.js'
import { RLP } from '@theqrl/rlp'
import { bytesToBigInt, equalsBytes, qrl } from '@theqrl/util'

import {
  BASE_FEE_CHANGE_DENOMINATOR,
  ELASTICITY_MULTIPLIER,
  MAX_EXTRA_DATA_BYTES,
  MAX_GAS_LIMIT,
  MIN_GAS_LIMIT,
} from './constants.ts'
import { blockError, blockValidationError } from './errors.ts'
import {
  bigintToRLP,
  copyBytes,
  emptyRootHash,
  hex,
  optionalQuantity,
  quantity,
  validateBloom,
  validateHash,
  validateRoot,
  zeroBloom,
  zeroHash,
  zeroRoot,
} from './utils.ts'

import type { Input } from '@theqrl/rlp'
import type { JSONHex } from './utils.ts'

const MAX_UINT64 = (1n << 64n) - 1n
const HEADER_FIELDS = 14

export interface BlockHeaderData {
  parentHash?: Uint8Array
  number?: bigint
  timestamp?: bigint
  gasLimit?: bigint
  gasUsed?: bigint
  baseFee?: bigint
  coinbase?: qrl.Address
  transactionsRoot?: Uint8Array
  receiptsRoot?: Uint8Array
  stateRoot?: Uint8Array
  logsBloom?: Uint8Array
  random?: Uint8Array
  extraData?: Uint8Array
  withdrawalsRoot?: Uint8Array
}

export interface BlockHeaderJSON {
  parentHash: JSONHex
  miner: string
  stateRoot: JSONHex
  transactionsRoot: JSONHex
  receiptsRoot: JSONHex
  logsBloom: JSONHex
  number: JSONHex
  gasLimit: JSONHex
  gasUsed: JSONHex
  timestamp: JSONHex
  extraData: JSONHex
  prevRandao: JSONHex
  baseFeePerGas?: JSONHex
  withdrawalsRoot: JSONHex
  hash: JSONHex
}

export class BlockHeader {
  public readonly parentHash: Uint8Array
  public readonly number: bigint
  public readonly timestamp: bigint
  public readonly gasLimit: bigint
  public readonly gasUsed: bigint
  public readonly baseFee: bigint
  public readonly coinbase: qrl.Address
  public readonly transactionsRoot: Uint8Array
  public readonly receiptsRoot: Uint8Array
  public readonly stateRoot: Uint8Array
  public readonly logsBloom: Uint8Array
  public readonly random: Uint8Array
  public readonly extraData: Uint8Array
  public readonly withdrawalsRoot: Uint8Array

  private readonly cachedHash: Uint8Array

  public constructor(data: BlockHeaderData = {}) {
    this.parentHash = validateHash('QRL header parentHash', data.parentHash ?? zeroHash())
    this.number = data.number ?? 0n
    this.timestamp = data.timestamp ?? 0n
    this.gasLimit = data.gasLimit ?? 0n
    this.gasUsed = data.gasUsed ?? 0n
    this.baseFee = data.baseFee ?? 0n
    this.coinbase = data.coinbase ?? qrl.Address.zero()
    this.transactionsRoot = validateRoot(
      'QRL header transactionsRoot',
      data.transactionsRoot ?? emptyRootHash(),
    )
    this.receiptsRoot = validateRoot(
      'QRL header receiptsRoot',
      data.receiptsRoot ?? emptyRootHash(),
    )
    this.stateRoot = validateRoot('QRL header stateRoot', data.stateRoot ?? zeroRoot())
    this.logsBloom =
      data.logsBloom === undefined
        ? zeroBloom()
        : validateBloom('QRL header logsBloom', data.logsBloom)
    this.random = validateHash('QRL header random', data.random ?? zeroHash())
    this.extraData = copyBytes(data.extraData ?? new Uint8Array(0))
    this.withdrawalsRoot = validateRoot(
      'QRL header withdrawalsRoot',
      data.withdrawalsRoot ?? emptyRootHash(),
    )

    for (const [name, value] of [
      ['number', this.number],
      ['timestamp', this.timestamp],
      ['gasLimit', this.gasLimit],
      ['gasUsed', this.gasUsed],
      ['baseFee', this.baseFee],
    ] as const) {
      if (value < 0n) {
        throw blockError(`QRL header ${name} must be non-negative`)
      }
    }
    // go-qrl holds the gas and the time of a header in 64 bits each.
    for (const [name, value] of [
      ['timestamp', this.timestamp],
      ['gasLimit', this.gasLimit],
      ['gasUsed', this.gasUsed],
    ] as const) {
      if (value > MAX_UINT64) {
        throw blockError(`QRL header ${name} must fit in 64 bits`)
      }
    }

    // As in go-qrl, a block hash is the Keccak-512 hash of the RLP of its header.
    this.cachedHash = keccak_512(RLP.encode(this.raw() as Input))
    Object.freeze(this)
  }

  public raw(): Input[] {
    const fields: Input[] = [
      this.parentHash,
      this.coinbase.toBytes(),
      this.stateRoot,
      this.transactionsRoot,
      this.receiptsRoot,
      this.logsBloom,
      bigintToRLP(this.number),
      bigintToRLP(this.gasLimit),
      bigintToRLP(this.gasUsed),
      bigintToRLP(this.timestamp),
      this.extraData,
      this.random,
      bigintToRLP(this.baseFee),
    ]
    fields.push(this.withdrawalsRoot)
    return fields
  }

  public serialize(): Uint8Array {
    return RLP.encode(this.raw() as Input)
  }

  /** Reads a header from its decoded RLP, taking what go-qrl takes. */
  public static fromRaw(values: unknown): BlockHeader {
    if (!Array.isArray(values)) {
      throw blockError('Invalid QRL header: expected a list')
    }
    if (values.length !== HEADER_FIELDS) {
      throw blockError(`Invalid QRL header: expected ${HEADER_FIELDS} fields`)
    }
    const fields = values as unknown[]
    for (const field of fields) {
      if (!(field instanceof Uint8Array)) {
        throw blockError('Invalid QRL header field')
      }
    }
    const [
      parentHash,
      coinbase,
      stateRoot,
      transactionsRoot,
      receiptsRoot,
      logsBloom,
      number,
      gasLimit,
      gasUsed,
      timestamp,
      extraData,
      random,
      baseFee,
      withdrawalsRoot,
    ] = fields as Uint8Array[]
    if (coinbase.length !== qrl.ADDRESS_BYTES) {
      throw blockError(`Invalid QRL header coinbase length=${coinbase.length}`)
    }

    return new BlockHeader({
      parentHash,
      coinbase: qrl.Address.fromBytes(coinbase),
      stateRoot,
      transactionsRoot,
      receiptsRoot,
      logsBloom,
      number: integer('number', number),
      gasLimit: integer('gasLimit', gasLimit),
      gasUsed: integer('gasUsed', gasUsed),
      timestamp: integer('timestamp', timestamp),
      extraData,
      random,
      baseFee: integer('baseFee', baseFee),
      withdrawalsRoot,
    })
  }

  public static fromSerialized(serialized: Uint8Array): BlockHeader {
    return BlockHeader.fromRaw(RLP.decode(serialized))
  }

  /**
   * The base fee go-qrl gives the block after this one. It stays where the
   * block used half of its gas limit, and moves with what it used above or
   * below that, by at most an eighth.
   */
  public calcNextBaseFee(): bigint {
    const gasTarget = this.gasLimit / ELASTICITY_MULTIPLIER
    if (this.gasUsed === gasTarget) {
      return this.baseFee
    }
    if (gasTarget === 0n) {
      throw blockError('QRL header gas limit leaves no gas for the base fee to aim at')
    }
    if (this.gasUsed > gasTarget) {
      const delta =
        ((this.gasUsed - gasTarget) * this.baseFee) / gasTarget / BASE_FEE_CHANGE_DENOMINATOR
      // It goes up by 1 at least.
      return this.baseFee + (delta < 1n ? 1n : delta)
    }
    const delta =
      ((gasTarget - this.gasUsed) * this.baseFee) / gasTarget / BASE_FEE_CHANGE_DENOMINATOR
    return this.baseFee - delta
  }

  /**
   * Checks the header against the header of its parent, as go-qrl does and in
   * its order: a header that breaks more than one rule is refused for the
   * first. Throws a BlockValidationError whose code names the rule.
   */
  public validate(parent: BlockHeader): void {
    // go-qrl looks the parent up by the hash the header has for it.
    if (!equalsBytes(this.parentHash, parent.cachedHash)) {
      throw blockValidationError(
        'UNKNOWN_ANCESTOR',
        'QRL header is not of the parent it is checked against',
      )
    }
    if (this.extraData.length > MAX_EXTRA_DATA_BYTES) {
      throw blockValidationError(
        'EXTRA_DATA_TOO_LONG',
        `QRL header extra data is longer than ${MAX_EXTRA_DATA_BYTES} bytes`,
      )
    }
    if (this.timestamp <= parent.timestamp) {
      throw blockValidationError(
        'INVALID_TIMESTAMP',
        'QRL header time is not after the time of its parent',
      )
    }
    if (this.gasLimit > MAX_GAS_LIMIT) {
      throw blockValidationError(
        'GAS_LIMIT_TOO_HIGH',
        `QRL header gas limit is above ${MAX_GAS_LIMIT}`,
      )
    }
    if (this.gasUsed > this.gasLimit) {
      throw blockValidationError(
        'GAS_USED_ABOVE_GAS_LIMIT',
        'QRL header gas used is above its gas limit',
      )
    }
    if (this.number - parent.number !== 1n) {
      throw blockValidationError(
        'INVALID_NUMBER',
        'QRL header number is not the one after the number of its parent',
      )
    }
    if (this.gasLimit < MIN_GAS_LIMIT) {
      throw blockValidationError(
        'GAS_LIMIT_TOO_LOW',
        `QRL header gas limit is below ${MIN_GAS_LIMIT}`,
      )
    }
    if (this.baseFee !== parent.calcNextBaseFee()) {
      throw blockValidationError(
        'INVALID_BASE_FEE',
        'QRL header base fee is not the one its parent gives it',
      )
    }
  }

  public hash(): Uint8Array {
    return copyBytes(this.cachedHash)
  }

  public toJSON(): BlockHeaderJSON {
    return {
      parentHash: hex(this.parentHash),
      miner: this.coinbase.toString(),
      stateRoot: hex(this.stateRoot),
      transactionsRoot: hex(this.transactionsRoot),
      receiptsRoot: hex(this.receiptsRoot),
      logsBloom: hex(this.logsBloom),
      number: quantity(this.number),
      gasLimit: quantity(this.gasLimit),
      gasUsed: quantity(this.gasUsed),
      timestamp: quantity(this.timestamp),
      extraData: hex(this.extraData),
      prevRandao: hex(this.random),
      baseFeePerGas: optionalQuantity(this.baseFee),
      withdrawalsRoot: hex(this.withdrawalsRoot),
      hash: hex(this.cachedHash),
    }
  }
}

// go-qrl takes an integer in its shortest form only: without leading zero bytes.
function integer(name: string, value: Uint8Array): bigint {
  if (value[0] === 0) {
    throw blockError(`QRL header ${name} has leading zero bytes`)
  }
  return bytesToBigInt(value)
}
