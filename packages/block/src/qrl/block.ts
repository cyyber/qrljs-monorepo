import { RLP } from '@theqrl/rlp'
import { qrl as txQrl } from '@theqrl/tx'
import { equalsBytes } from '@theqrl/util'

import { createReceiptsBloom } from './bloom.ts'
import { MAX_BLOCK_SIZE } from './constants.ts'
import { blockError, blockValidationError } from './errors.ts'
import { BlockHeader, type BlockHeaderData, type BlockHeaderJSON } from './header.ts'
import { genTransactionsRoot, genWithdrawalsRoot } from './roots.ts'
import { hex } from './utils.ts'
import { Withdrawal, type WithdrawalJSON } from './withdrawal.ts'

import type { Input } from '@theqrl/rlp'
import type { Receipt, ReceiptJSON } from './receipt.ts'
import type { JSONHex } from './utils.ts'

export interface BlockData {
  header?: BlockHeader | BlockHeaderData
  transactions?: txQrl.DynamicFeeTransaction[]
  withdrawals?: Withdrawal[]
  receipts?: Receipt[]
}

export interface BlockJSON {
  hash: JSONHex
  header: BlockHeaderJSON
  transactions: ReturnType<txQrl.DynamicFeeTransaction['toJSON']>[]
  withdrawals: WithdrawalJSON[]
  receipts: ReceiptJSON[]
}

export class Block {
  public readonly header: BlockHeader
  public readonly transactions: readonly txQrl.DynamicFeeTransaction[]
  public readonly withdrawals: readonly Withdrawal[]
  public readonly receipts: readonly Receipt[]

  public constructor(data: BlockData = {}) {
    this.transactions = Object.freeze([...(data.transactions ?? [])])
    this.withdrawals = Object.freeze([...(data.withdrawals ?? [])])
    this.receipts = Object.freeze([...(data.receipts ?? [])])
    this.header = normalizeHeader(data.header, this.receipts)

    Object.freeze(this)
  }

  public hash(): Uint8Array {
    return this.header.hash()
  }

  /**
   * The block as go-qrl encodes it: its header, its transactions and its
   * withdrawals. The receipts are not of it.
   */
  public raw(): Input[] {
    return [
      this.header.raw(),
      this.transactions.map((tx) => tx.serialize()),
      this.withdrawals.map((withdrawal) => withdrawal.raw()),
    ]
  }

  public serialize(): Uint8Array {
    return RLP.encode(this.raw())
  }

  /** The size of the block as go-qrl counts it: the length of its RLP. */
  public size(): number {
    return this.serialize().length
  }

  /**
   * Checks the transactions and the withdrawals of the block against its
   * header, as go-qrl does and in its order: the size of the block, the root
   * of its transactions, the root of its withdrawals.
   */
  public async validateData(): Promise<void> {
    if (this.size() > MAX_BLOCK_SIZE) {
      throw blockValidationError('BLOCK_OVERSIZED', 'QRL block is above the largest size')
    }
    const transactionsRoot = await genTransactionsRoot(this.transactions)
    if (!equalsBytes(transactionsRoot, this.header.transactionsRoot)) {
      throw blockValidationError(
        'TRANSACTIONS_ROOT_MISMATCH',
        'QRL block transactions do not have the root in its header',
      )
    }
    const withdrawalsRoot = await genWithdrawalsRoot(this.withdrawals)
    if (!equalsBytes(withdrawalsRoot, this.header.withdrawalsRoot)) {
      throw blockValidationError(
        'WITHDRAWALS_ROOT_MISMATCH',
        'QRL block withdrawals do not have the root in its header',
      )
    }
  }

  /** Reads a block from its decoded RLP, taking what go-qrl takes. */
  public static fromRaw(values: unknown): Block {
    if (!Array.isArray(values)) {
      throw blockError('Invalid QRL block: expected a list')
    }
    if (values.length !== 3) {
      throw blockError('Invalid QRL block: expected a header, transactions and withdrawals')
    }
    const [header, transactions, withdrawals] = values as unknown[]
    if (!Array.isArray(transactions)) {
      throw blockError('Invalid QRL block transactions: expected a list')
    }
    if (!Array.isArray(withdrawals)) {
      throw blockError('Invalid QRL block withdrawals: expected a list')
    }

    return new Block({
      header: BlockHeader.fromRaw(header),
      transactions: (transactions as unknown[]).map((transaction) => {
        if (!(transaction instanceof Uint8Array)) {
          throw blockError('Invalid QRL block transaction: expected bytes')
        }
        return txQrl.DynamicFeeTransaction.fromSerialized(transaction)
      }),
      withdrawals: (withdrawals as unknown[]).map((withdrawal) => Withdrawal.fromRaw(withdrawal)),
    })
  }

  public static fromSerialized(serialized: Uint8Array): Block {
    return Block.fromRaw(RLP.decode(serialized))
  }

  public toJSON(): BlockJSON {
    return {
      hash: hex(this.hash()),
      header: this.header.toJSON(),
      transactions: this.transactions.map((tx) => tx.toJSON()),
      withdrawals: this.withdrawals.map((withdrawal) => withdrawal.toJSON()),
      receipts: this.receipts.map((receipt) => receipt.toJSON()),
    }
  }
}

function normalizeHeader(
  header: BlockHeader | BlockHeaderData | undefined,
  receipts: readonly Receipt[],
): BlockHeader {
  if (header instanceof BlockHeader) {
    return header
  }
  const gasUsed = receipts.at(-1)?.cumulativeGasUsed
  return new BlockHeader({
    ...header,
    gasUsed: header?.gasUsed ?? gasUsed ?? 0n,
    logsBloom: header?.logsBloom ?? createReceiptsBloom(receipts),
  })
}
