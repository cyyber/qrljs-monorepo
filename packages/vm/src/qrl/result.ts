import type { qrl as qrvmQrl } from '@theqrl/qrvm'
import type { qrl } from '@theqrl/util'

export interface RunTxResult {
  txHash: Uint8Array
  sender: qrl.Address
  to?: qrl.Address
  createdAddress?: qrl.Address
  returnValue: Uint8Array
  gasUsed: bigint
  gasRemaining: bigint
  gasRefund: bigint
  totalGasSpent: bigint
  effectiveGasPrice: bigint
  executionError?: Error
  status: 0 | 1
  logs?: qrvmQrl.ExecutionLog[]
}
