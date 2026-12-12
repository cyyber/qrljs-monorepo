import { RLP } from '@theqrl/rlp'
import { qrl as txQrl } from '@theqrl/tx'
import { equalsBytes } from '@theqrl/util'

import { createQRLReceiptsBloom } from './bloom.ts'
import { QRL_MAX_BLOCK_SIZE } from './constants.ts'
import { qrlBlockError, qrlBlockValidationError } from './errors.ts'
import { QRLBlockHeader, type QRLBlockHeaderData, type QRLBlockHeaderJSON } from './header.ts'
import { genQRLTransactionsRoot, genQRLWithdrawalsRoot } from './roots.ts'
import { hex } from './utils.ts'
import { QRLWithdrawal, type QRLWithdrawalJSON } from './withdrawal.ts'

import type { Input } from '@theqrl/rlp'
import type { QRLReceipt, QRLReceiptJSON } from './receipt.ts'
import type { QRLJSONHex } from './utils.ts'

export interface QRLBlockData {
  header?: QRLBlockHeader | QRLBlockHeaderData
  transactions?: txQrl.QRLDynamicFeeTransaction[]
  withdrawals?: QRLWithdrawal[]
  receipts?: QRLReceipt[]
}

export interface QRLBlockJSON {
  hash: QRLJSONHex
  header: QRLBlockHeaderJSON
  transactions: ReturnType<txQrl.QRLDynamicFeeTransaction['toJSON']>[]
  withdrawals: QRLWithdrawalJSON[]
  receipts: QRLReceiptJSON[]
}

export class QRLBlock {
  public readonly header: QRLBlockHeader
  public readonly transactions: readonly txQrl.QRLDynamicFeeTransaction[]
  public readonly withdrawals: readonly QRLWithdrawal[]
  public readonly receipts: readonly QRLReceipt[]

  public constructor(data: QRLBlockData = {}) {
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
    if (this.size() > QRL_MAX_BLOCK_SIZE) {
      throw qrlBlockValidationError('BLOCK_OVERSIZED', 'QRL block is above the largest size')
    }
    const transactionsRoot = await genQRLTransactionsRoot(this.transactions)
    if (!equalsBytes(transactionsRoot, this.header.transactionsRoot)) {
      throw qrlBlockValidationError(
        'TRANSACTIONS_ROOT_MISMATCH',
        'QRL block transactions do not have the root in its header',
      )
    }
    const withdrawalsRoot = await genQRLWithdrawalsRoot(this.withdrawals)
    if (!equalsBytes(withdrawalsRoot, this.header.withdrawalsRoot)) {
      throw qrlBlockValidationError(
        'WITHDRAWALS_ROOT_MISMATCH',
        'QRL block withdrawals do not have the root in its header',
      )
    }
  }

  /** Reads a block from its decoded RLP, taking what go-qrl takes. */
  public static fromRaw(values: unknown): QRLBlock {
    if (!Array.isArray(values)) {
      throw qrlBlockError('Invalid QRL block: expected a list')
    }
    if (values.length !== 3) {
      throw qrlBlockError('Invalid QRL block: expected a header, transactions and withdrawals')
    }
    const [header, transactions, withdrawals] = values as unknown[]
    if (!Array.isArray(transactions)) {
      throw qrlBlockError('Invalid QRL block transactions: expected a list')
    }
    if (!Array.isArray(withdrawals)) {
      throw qrlBlockError('Invalid QRL block withdrawals: expected a list')
    }

    return new QRLBlock({
      header: QRLBlockHeader.fromRaw(header),
      transactions: (transactions as unknown[]).map((transaction) => {
        if (!(transaction instanceof Uint8Array)) {
          throw qrlBlockError('Invalid QRL block transaction: expected bytes')
        }
        return txQrl.QRLDynamicFeeTransaction.fromSerialized(transaction)
      }),
      withdrawals: (withdrawals as unknown[]).map((withdrawal) =>
        QRLWithdrawal.fromRaw(withdrawal),
      ),
    })
  }

  public static fromSerialized(serialized: Uint8Array): QRLBlock {
    return QRLBlock.fromRaw(RLP.decode(serialized))
  }

  public toJSON(): QRLBlockJSON {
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
  header: QRLBlockHeader | QRLBlockHeaderData | undefined,
  receipts: readonly QRLReceipt[],
): QRLBlockHeader {
  if (header instanceof QRLBlockHeader) {
    return header
  }
  const gasUsed = receipts.at(-1)?.cumulativeGasUsed
  return new QRLBlockHeader({
    ...header,
    gasUsed: header?.gasUsed ?? gasUsed ?? 0n,
    logsBloom: header?.logsBloom ?? createQRLReceiptsBloom(receipts),
  })
}
