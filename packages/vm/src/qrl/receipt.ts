import { qrl as blockQrl } from '@theqrl/block'

import type { RunTxResult } from './result.ts'

export interface CreateReceiptFromRunTxResultOptions {
  result: RunTxResult
  blockHash?: Uint8Array
  blockNumber?: bigint
  transactionIndex?: number
  cumulativeGasUsed?: bigint
  logs?: blockQrl.Log[]
}

export function createReceiptFromRunTxResult(
  options: CreateReceiptFromRunTxResultOptions,
): blockQrl.Receipt {
  const { result } = options
  return new blockQrl.Receipt({
    txHash: result.txHash,
    blockHash: options.blockHash,
    blockNumber: options.blockNumber,
    transactionIndex: options.transactionIndex,
    from: result.sender,
    to: result.to,
    // As in go-qrl, the receipt of a creation has the address also when the
    // creation failed.
    createdAddress: result.createdAddress,
    status: result.status,
    gasUsed: result.gasUsed,
    cumulativeGasUsed: options.cumulativeGasUsed ?? result.gasUsed,
    effectiveGasPrice: result.effectiveGasPrice,
    logs: options.logs ?? logsFromResult(result),
  })
}

function logsFromResult(result: RunTxResult): blockQrl.Log[] {
  return (result.logs ?? []).map(
    (log) =>
      new blockQrl.Log({
        address: log.address,
        topics: log.topics.map((topic) => new Uint8Array(topic)),
        data: new Uint8Array(log.data),
      }),
  )
}
