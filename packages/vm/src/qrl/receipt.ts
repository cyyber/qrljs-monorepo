import { qrl as blockQrl } from '@theqrl/block'

import type { QRLRunTxResult } from './result.ts'

export interface CreateQRLReceiptFromRunTxResultOptions {
  result: QRLRunTxResult
  blockHash?: Uint8Array
  blockNumber?: bigint
  transactionIndex?: number
  cumulativeGasUsed?: bigint
  logs?: blockQrl.QRLLog[]
}

export function createQRLReceiptFromRunTxResult(
  options: CreateQRLReceiptFromRunTxResultOptions,
): blockQrl.QRLReceipt {
  const { result } = options
  return new blockQrl.QRLReceipt({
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

function logsFromResult(result: QRLRunTxResult): blockQrl.QRLLog[] {
  return (result.logs ?? []).map(
    (log) =>
      new blockQrl.QRLLog({
        address: log.address,
        topics: log.topics.map((topic) => new Uint8Array(topic)),
        data: new Uint8Array(log.data),
      }),
  )
}
