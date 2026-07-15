import type { qrl as blockQrl } from '@theqrl/block'
import type { qrl as stateQrl } from '@theqrl/statemanager'
import type { qrl as txQrl } from '@theqrl/tx'
import type { qrl } from '@theqrl/util'
import type { QRLRunTxResult } from './result.ts'

export type QRLChainSnapshotId = bigint

export interface QRLChainSnapshot {
  id: QRLChainSnapshotId
  /** Chain height when the snapshot was taken. */
  blockNumber: bigint
  stateManager: stateQrl.QRLStateManager
  pendingStateManager?: stateQrl.QRLStateManager
  latestBlockHash: Uint8Array
  blocksByNumber: Map<string, blockQrl.QRLBlock>
  blocksByHash: Map<string, blockQrl.QRLBlock>
  transactionsByHash: Map<
    string,
    {
      tx: txQrl.QRLDynamicFeeTransaction
      sender: qrl.QRLAddress
    }
  >
  receiptsByTxHash: Map<string, blockQrl.QRLReceipt>
  pendingTransactions: txQrl.QRLDynamicFeeTransaction[]
  pendingSenders: qrl.QRLAddress[]
  pendingResults: QRLRunTxResult[]
  pendingTimeIncrease: bigint
  totalTimeIncrement: bigint
  nextBlockTimestamp?: bigint
  pendingBlockTimestamp?: bigint
  stateBeforeByBlock: Map<string, stateQrl.QRLStateManager>
}
