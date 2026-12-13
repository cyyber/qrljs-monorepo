import { qrl as txQrl } from '@theqrl/tx'

import type { qrl } from '@theqrl/util'

import { createLogsBloom } from './bloom.ts'
import { blockError } from './errors.ts'
import type { Log } from './log.ts'
import {
  copyBytes,
  hex,
  numberQuantity,
  optionalHex,
  optionalNumberQuantity,
  optionalQuantity,
  quantity,
  validateBloom,
  validateHash,
} from './utils.ts'

import type { JSONHex } from './utils.ts'

export interface ReceiptData {
  txHash: Uint8Array
  blockHash?: Uint8Array
  blockNumber?: bigint
  transactionIndex?: number
  from: qrl.Address
  to?: qrl.Address
  createdAddress?: qrl.Address
  status: 0 | 1
  gasUsed: bigint
  cumulativeGasUsed: bigint
  effectiveGasPrice?: bigint
  logs?: Log[]
  logsBloom?: Uint8Array
}

export interface ReceiptJSON {
  type: JSONHex
  transactionHash: JSONHex
  blockHash?: JSONHex
  blockNumber?: JSONHex
  transactionIndex?: JSONHex
  from: string
  to?: string
  contractAddress?: string
  status: JSONHex
  gasUsed: JSONHex
  cumulativeGasUsed: JSONHex
  effectiveGasPrice?: JSONHex
  logsBloom: JSONHex
  logs: ReturnType<Log['toJSON']>[]
}

export class Receipt {
  public readonly blockNumber?: bigint
  public readonly transactionIndex?: number
  public readonly from: qrl.Address
  public readonly to?: qrl.Address
  public readonly createdAddress?: qrl.Address
  public readonly status: 0 | 1
  public readonly gasUsed: bigint
  public readonly cumulativeGasUsed: bigint
  public readonly effectiveGasPrice?: bigint

  private readonly _txHash: Uint8Array
  private readonly _blockHash?: Uint8Array
  private readonly _logs: readonly Log[]
  private readonly _logsBloom: Uint8Array

  public constructor(data: ReceiptData) {
    this._txHash = validateHash('QRL receipt txHash', data.txHash)
    this._blockHash =
      data.blockHash === undefined
        ? undefined
        : validateHash('QRL receipt blockHash', data.blockHash)
    this.blockNumber = data.blockNumber
    this.transactionIndex = data.transactionIndex
    this.from = data.from
    this.to = data.to
    this.createdAddress = data.createdAddress
    this.status = data.status
    this.gasUsed = data.gasUsed
    this.cumulativeGasUsed = data.cumulativeGasUsed
    this.effectiveGasPrice = data.effectiveGasPrice
    this._logs = Object.freeze([...(data.logs ?? [])])
    this._logsBloom =
      data.logsBloom === undefined
        ? createLogsBloom(this._logs)
        : validateBloom('QRL receipt logsBloom', data.logsBloom)

    if (this.status !== 0 && this.status !== 1) {
      throw blockError(`Invalid QRL receipt status=${this.status}`)
    }
    if (this.gasUsed < 0n || this.cumulativeGasUsed < 0n) {
      throw blockError('QRL receipt gas values must be non-negative')
    }
    if (this.effectiveGasPrice !== undefined && this.effectiveGasPrice < 0n) {
      throw blockError('QRL receipt effective gas price must be non-negative')
    }

    Object.freeze(this)
  }

  public get txHash(): Uint8Array {
    return copyBytes(this._txHash)
  }

  public get blockHash(): Uint8Array | undefined {
    return this._blockHash === undefined ? undefined : copyBytes(this._blockHash)
  }

  public get logs(): readonly Log[] {
    return Object.freeze([...this._logs])
  }

  public get logsBloom(): Uint8Array {
    return copyBytes(this._logsBloom)
  }

  public withInclusion(data: {
    blockHash: Uint8Array
    blockNumber: bigint
    transactionIndex: number
    cumulativeGasUsed?: bigint
    logIndexStart?: number
  }): Receipt {
    let logIndex = data.logIndexStart ?? 0
    const includedLogs = this._logs.map((log) =>
      log.withInclusion({
        blockHash: data.blockHash,
        blockNumber: data.blockNumber,
        txHash: this._txHash,
        txIndex: data.transactionIndex,
        index: logIndex++,
      }),
    )
    return new Receipt({
      txHash: this._txHash,
      blockHash: data.blockHash,
      blockNumber: data.blockNumber,
      transactionIndex: data.transactionIndex,
      from: this.from,
      to: this.to,
      createdAddress: this.createdAddress,
      status: this.status,
      gasUsed: this.gasUsed,
      cumulativeGasUsed: data.cumulativeGasUsed ?? this.cumulativeGasUsed,
      effectiveGasPrice: this.effectiveGasPrice,
      logs: includedLogs,
      logsBloom: this._logsBloom,
    })
  }

  public toJSON(): ReceiptJSON {
    return {
      // The type of the transaction: go-qrl has the one.
      type: numberQuantity(txQrl.DYNAMIC_FEE_TX_TYPE),
      transactionHash: hex(this._txHash),
      blockHash: optionalHex(this._blockHash),
      blockNumber: optionalQuantity(this.blockNumber),
      transactionIndex: optionalNumberQuantity(this.transactionIndex),
      from: this.from.toString(),
      to: this.to?.toString(),
      contractAddress: this.createdAddress?.toString(),
      status: quantity(BigInt(this.status)),
      gasUsed: quantity(this.gasUsed),
      cumulativeGasUsed: quantity(this.cumulativeGasUsed),
      effectiveGasPrice: optionalQuantity(this.effectiveGasPrice),
      logsBloom: hex(this._logsBloom),
      logs: this._logs.map((log) => log.toJSON()),
    }
  }
}
