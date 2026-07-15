import { qrl as blockQrl } from '@theqrl/block'
import { qrl as evmQrl } from '@theqrl/evm'
import { qrl as stateQrl } from '@theqrl/statemanager'
import type { qrl as txQrl } from '@theqrl/tx'
import { QRLJSErrorWithoutCode, qrl } from '@theqrl/util'

import { cloneQRLMap, qrlLookupKey, qrlNumberKey } from './blockLookup.ts'
import { type QRLRunTxContext } from './context.ts'
import { createQRLReceiptFromRunTxResult } from './receipt.ts'
import { type QRLRunTxOptions, runQRLTx } from './runTx.ts'

import type { QRLRunTxResult } from './result.ts'
import type { QRLChainSnapshot, QRLChainSnapshotId } from './snapshot.ts'

export interface QRLLocalChainOptions {
  stateManager?: stateQrl.QRLStateManager
  evm?: evmQrl.QRLEVM
  context?: QRLRunTxContext
  genesisHeader?: blockQrl.QRLBlockHeaderData
  genesisBlock?: blockQrl.QRLBlock
  automine?: boolean
  /**
   * Observer for contract console logging, forwarded to every EVM instance
   * the chain constructs. Not attached to a caller-supplied `evm`.
   */
  consoleLogListener?: evmQrl.QRLConsoleLogListener
  /** Skip the deployed-code size limit on this chain (local testing only). */
  allowUnlimitedContractSize?: boolean
}

export interface QRLLocalChainRunTxOptions extends Omit<QRLRunTxOptions, 'stateManager' | 'evm'> {
  mine?: boolean
}

export interface QRLLocalChainRunTxResult {
  runTxResult: QRLRunTxResult
  transaction: txQrl.QRLDynamicFeeTransaction
  receipt?: blockQrl.QRLReceipt
  block?: blockQrl.QRLBlock
}

export interface QRLMineBlockOptions {
  timestamp?: bigint
  coinbase?: qrl.QRLAddress
  gasLimit?: bigint
  baseFee?: bigint
}

interface PendingQRLTransaction {
  tx: txQrl.QRLDynamicFeeTransaction
  sender: qrl.QRLAddress
  result: QRLRunTxResult
}

export interface QRLIndexedTransaction {
  tx: txQrl.QRLDynamicFeeTransaction
  sender: qrl.QRLAddress
}

export class QRLLocalChain {
  public stateManager: stateQrl.QRLStateManager
  public evm: evmQrl.QRLEVM

  private pendingStateManager?: stateQrl.QRLStateManager
  private pendingEvm?: evmQrl.QRLEVM

  private readonly automine: boolean
  private readonly context?: QRLRunTxContext
  private readonly consoleLogListener?: evmQrl.QRLConsoleLogListener
  private readonly allowUnlimitedContractSize?: boolean
  private consoleLogsSuppressed = 0

  private readonly emitConsoleLog: evmQrl.QRLConsoleLogListener = (input) => {
    if (this.consoleLogsSuppressed === 0) {
      this.consoleLogListener?.(input)
    }
  }
  private latestBlockHash: Uint8Array
  private nextSnapshotId = 1n
  private pendingTimeIncrease = 0n
  private totalTimeIncrement = 0n
  private nextBlockTimestamp?: bigint
  // Timestamp frozen for the block being assembled from pending
  // transactions: fixed when the FIRST pending transaction executes, so the
  // mined header matches the context those transactions ran under (later
  // time controls apply to subsequent blocks).
  private pendingBlockTimestamp?: bigint
  private blocksByNumber = new Map<string, blockQrl.QRLBlock>()
  private blocksByHash = new Map<string, blockQrl.QRLBlock>()
  private transactionsByHash = new Map<string, QRLIndexedTransaction>()
  private receiptsByTxHash = new Map<string, blockQrl.QRLReceipt>()
  private pending: PendingQRLTransaction[] = []
  private snapshots = new Map<string, QRLChainSnapshot>()
  private stateBeforeByBlock = new Map<string, stateQrl.QRLStateManager>()

  public constructor(options: QRLLocalChainOptions = {}) {
    this.consoleLogListener = options.consoleLogListener
    this.allowUnlimitedContractSize = options.allowUnlimitedContractSize
    this.stateManager = options.stateManager ?? new stateQrl.QRLStateManager()
    this.evm =
      options.evm ??
      new evmQrl.QRLEVM({
        stateManager: this.stateManager,
        consoleLogListener: this.emitConsoleLog,
        allowUnlimitedContractSize: this.allowUnlimitedContractSize,
      })
    this.context = options.context
    this.automine = options.automine ?? true

    const genesis = options.genesisBlock ?? createGenesisBlock(options)
    this.latestBlockHash = genesis.hash()
    this.indexBlock(genesis)
  }

  /**
   * The chain's console log emitter (respects suppression), or undefined when
   * no listener is configured. Use it to attach console logging to ephemeral
   * EVM instances that execute against chain state.
   */
  public get consoleLogEmitter(): evmQrl.QRLConsoleLogListener | undefined {
    return this.consoleLogListener === undefined ? undefined : this.emitConsoleLog
  }

  /**
   * Runs `fn` with console log emission suppressed. Used by gas estimation,
   * which re-executes the same transaction many times during binary search.
   */
  public async suppressConsoleLogs<T>(fn: () => Promise<T>): Promise<T> {
    this.consoleLogsSuppressed++
    try {
      return await fn()
    } finally {
      this.consoleLogsSuppressed--
    }
  }

  public getLatestBlock(): blockQrl.QRLBlock {
    return this.blocksByHash.get(qrlLookupKey(this.latestBlockHash))!
  }

  public getBlockNumber(): bigint {
    return this.getLatestBlock().header.number
  }

  public getBlockByNumber(number: bigint): blockQrl.QRLBlock | undefined {
    return this.blocksByNumber.get(qrlNumberKey(number))
  }

  public getBlockByHash(hash: Uint8Array): blockQrl.QRLBlock | undefined {
    return this.blocksByHash.get(qrlLookupKey(hash))
  }

  public getTransaction(hash: Uint8Array): txQrl.QRLDynamicFeeTransaction | undefined {
    return this.transactionsByHash.get(qrlLookupKey(hash))?.tx
  }

  public getIndexedTransaction(hash: Uint8Array): QRLIndexedTransaction | undefined {
    return this.transactionsByHash.get(qrlLookupKey(hash))
  }

  public getReceipt(hash: Uint8Array): blockQrl.QRLReceipt | undefined {
    return this.receiptsByTxHash.get(qrlLookupKey(hash))
  }

  public getPendingStateManager(): stateQrl.QRLStateManager {
    return this.pendingStateManager ?? this.stateManager
  }

  /**
   * The world state as of the START of the given block (before its
   * transactions executed). Retained for every mined block to support
   * historical transaction tracing; absent for the genesis block.
   */
  public getStateBefore(blockHash: Uint8Array): stateQrl.QRLStateManager | undefined {
    return this.stateBeforeByBlock.get(qrlLookupKey(blockHash))
  }

  public async getPendingBlock(options: QRLMineBlockOptions = {}): Promise<blockQrl.QRLBlock> {
    return this.buildBlockWithPending(
      this.pending,
      { timestamp: this.peekNextBlockTimestamp(), ...options },
      this.pendingStateManager ?? this.stateManager,
    )
  }

  public async runTx(options: QRLLocalChainRunTxOptions): Promise<QRLLocalChainRunTxResult> {
    const shouldMine = options.mine ?? this.automine
    const stateBefore = shouldMine ? this.stateManager.shallowCopy() : undefined
    const stateManager = shouldMine ? this.stateManager : this.ensurePendingStateManager()
    const evm = shouldMine ? this.evm : this.ensurePendingEvm(stateManager)
    const runTxResult = await runQRLTx({
      ...options,
      stateManager,
      evm,
      context:
        options.context ??
        nextBlockContext(this.context, this.getLatestBlock(), this.peekNextBlockTimestamp()),
    })
    const pending = { tx: options.tx, sender: runTxResult.sender, result: runTxResult }

    if (shouldMine) {
      const block = await this.mineBlockWithPending(
        [pending],
        { timestamp: this.resolveNextBlockTimestamp() },
        this.stateManager,
      )
      this.stateBeforeByBlock.set(qrlLookupKey(block.hash()), stateBefore!)
      return {
        runTxResult,
        transaction: options.tx,
        receipt: block.receipts[0],
        block,
      }
    }

    this.pending.push(pending)
    this.transactionsByHash.set(qrlLookupKey(options.tx.hash()), {
      tx: options.tx,
      sender: runTxResult.sender,
    })
    return {
      runTxResult,
      transaction: options.tx,
    }
  }

  /**
   * Accumulates a time shift applied to the next mined block. Because block
   * timestamps chain off the parent, one application shifts all descendants.
   * Returns the cumulative total of every increase ever applied.
   */
  public increaseTime(seconds: bigint): bigint {
    if (seconds < 0n) {
      throw QRLJSErrorWithoutCode('time increase must not be negative')
    }
    this.pendingTimeIncrease += seconds
    this.totalTimeIncrement += seconds
    return this.totalTimeIncrement
  }

  /**
   * One-shot timestamp override for the next mined block. Must be strictly
   * greater than the latest block timestamp; cleared once used.
   */
  public setNextBlockTimestamp(timestamp: bigint): void {
    // The lower bound is the FROZEN pending block timestamp when one is
    // open: the armed value will apply to the block AFTER it, so anything
    // at or below it would break header monotonicity.
    const lowerBound = this.pendingBlockTimestamp ?? this.getLatestBlock().header.timestamp
    if (timestamp <= lowerBound) {
      throw QRLJSErrorWithoutCode(
        `timestamp ${timestamp} is not greater than the next block timestamp lower bound ${lowerBound}`,
      )
    }
    this.nextBlockTimestamp = timestamp
  }

  /**
   * The timestamp the next mined block would get, without consuming any
   * pending time state. Explicit `mineBlock({ timestamp })` still wins.
   */
  public peekNextBlockTimestamp(): bigint {
    if (this.pendingBlockTimestamp !== undefined) {
      return this.pendingBlockTimestamp
    }
    const latestTimestamp = this.getLatestBlock().header.timestamp
    return this.nextBlockTimestamp ?? latestTimestamp + 1n + this.pendingTimeIncrease
  }

  private resolveNextBlockTimestamp(explicit?: bigint): bigint {
    const latestTimestamp = this.getLatestBlock().header.timestamp

    if (explicit !== undefined) {
      if (explicit <= latestTimestamp) {
        throw QRLJSErrorWithoutCode(
          `timestamp ${explicit} is not greater than the latest block timestamp ${latestTimestamp}`,
        )
      }
      return explicit
    }

    if (this.nextBlockTimestamp !== undefined) {
      const timestamp = this.nextBlockTimestamp
      this.nextBlockTimestamp = undefined
      return timestamp
    }

    const timestamp = latestTimestamp + 1n + this.pendingTimeIncrease
    this.pendingTimeIncrease = 0n
    return timestamp
  }

  public async mineBlock(options: QRLMineBlockOptions = {}): Promise<blockQrl.QRLBlock> {
    if (
      this.pending.length > 0 &&
      (options.timestamp !== undefined ||
        options.gasLimit !== undefined ||
        options.baseFee !== undefined ||
        options.coinbase !== undefined)
    ) {
      // Pending transactions already executed under the frozen block
      // context; overriding the header now would make the chain
      // inconsistent with what the contracts observed.
      throw QRLJSErrorWithoutCode('cannot override block options while pending transactions exist')
    }

    const resolvedOptions: QRLMineBlockOptions = {
      ...options,
      timestamp:
        this.pendingBlockTimestamp !== undefined
          ? this.pendingBlockTimestamp
          : this.resolveNextBlockTimestamp(options.timestamp),
    }
    this.pendingBlockTimestamp = undefined
    const pending = this.pending
    const pendingStateManager = this.pendingStateManager
    const stateBefore = this.stateManager.shallowCopy()
    this.pending = []

    if (pending.length === 0 || pendingStateManager === undefined) {
      const emptyBlock = await this.mineBlockWithPending(
        pending,
        resolvedOptions,
        this.stateManager,
      )
      this.stateBeforeByBlock.set(qrlLookupKey(emptyBlock.hash()), stateBefore)
      return emptyBlock
    }

    const block = await this.mineBlockWithPending(pending, resolvedOptions, pendingStateManager)
    this.stateBeforeByBlock.set(qrlLookupKey(block.hash()), stateBefore)
    this.stateManager = pendingStateManager
    this.evm = new evmQrl.QRLEVM({
      stateManager: this.stateManager,
      consoleLogListener: this.emitConsoleLog,
      allowUnlimitedContractSize: this.allowUnlimitedContractSize,
    })
    this.pendingStateManager = undefined
    this.pendingEvm = undefined
    return block
  }

  public async snapshot(): Promise<QRLChainSnapshotId> {
    const id = this.nextSnapshotId++
    this.snapshots.set(id.toString(10), {
      id,
      blockNumber: this.getBlockNumber(),
      stateManager: this.stateManager.shallowCopy(),
      pendingStateManager: this.pendingStateManager?.shallowCopy(),
      latestBlockHash: new Uint8Array(this.latestBlockHash),
      blocksByNumber: cloneQRLMap(this.blocksByNumber),
      blocksByHash: cloneQRLMap(this.blocksByHash),
      transactionsByHash: cloneQRLMap(this.transactionsByHash),
      receiptsByTxHash: cloneQRLMap(this.receiptsByTxHash),
      pendingTransactions: this.pending.map((entry) => entry.tx),
      pendingSenders: this.pending.map((entry) => entry.sender),
      pendingResults: this.pending.map((entry) => entry.result),
      pendingTimeIncrease: this.pendingTimeIncrease,
      totalTimeIncrement: this.totalTimeIncrement,
      nextBlockTimestamp: this.nextBlockTimestamp,
      pendingBlockTimestamp: this.pendingBlockTimestamp,
      stateBeforeByBlock: new Map(this.stateBeforeByBlock),
    })
    return id
  }

  /**
   * Chain height at the time the snapshot was taken, or undefined for an
   * unknown id. Lets callers capture exactly the blocks a revert discards.
   */
  public getSnapshotBlockNumber(snapshotId: QRLChainSnapshotId): bigint | undefined {
    return this.snapshots.get(snapshotId.toString(10))?.blockNumber
  }

  public async revert(snapshotId: QRLChainSnapshotId): Promise<boolean> {
    const key = snapshotId.toString(10)
    const snapshot = this.snapshots.get(key)
    if (snapshot === undefined) {
      return false
    }

    this.stateManager = snapshot.stateManager.shallowCopy()
    this.evm = new evmQrl.QRLEVM({
      stateManager: this.stateManager,
      consoleLogListener: this.emitConsoleLog,
      allowUnlimitedContractSize: this.allowUnlimitedContractSize,
    })
    this.pendingStateManager = snapshot.pendingStateManager?.shallowCopy()
    this.pendingEvm =
      this.pendingStateManager === undefined
        ? undefined
        : new evmQrl.QRLEVM({
            stateManager: this.pendingStateManager,
            consoleLogListener: this.emitConsoleLog,
            allowUnlimitedContractSize: this.allowUnlimitedContractSize,
          })
    this.latestBlockHash = new Uint8Array(snapshot.latestBlockHash)
    this.blocksByNumber = cloneQRLMap(snapshot.blocksByNumber)
    this.blocksByHash = cloneQRLMap(snapshot.blocksByHash)
    this.transactionsByHash = cloneQRLMap(snapshot.transactionsByHash)
    this.receiptsByTxHash = cloneQRLMap(snapshot.receiptsByTxHash)
    this.pending = snapshot.pendingTransactions.map((tx, index) => ({
      tx,
      sender: snapshot.pendingSenders[index],
      result: snapshot.pendingResults[index],
    }))
    this.pendingTimeIncrease = snapshot.pendingTimeIncrease
    this.totalTimeIncrement = snapshot.totalTimeIncrement
    this.nextBlockTimestamp = snapshot.nextBlockTimestamp
    this.pendingBlockTimestamp = snapshot.pendingBlockTimestamp
    this.stateBeforeByBlock = new Map(snapshot.stateBeforeByBlock)

    for (const [id] of this.snapshots) {
      if (BigInt(id) >= snapshotId) {
        this.snapshots.delete(id)
      }
    }
    return true
  }

  private async mineBlockWithPending(
    pending: readonly PendingQRLTransaction[],
    options: QRLMineBlockOptions = {},
    stateManager: stateQrl.QRLStateManager,
  ): Promise<blockQrl.QRLBlock> {
    const block = await this.buildBlockWithPending(pending, options, stateManager)

    this.indexBlock(block)
    for (const [index, entry] of pending.entries()) {
      const txHash = qrlLookupKey(entry.tx.hash())
      this.transactionsByHash.set(txHash, { tx: entry.tx, sender: entry.sender })
      this.receiptsByTxHash.set(txHash, block.receipts[index])
    }
    return block
  }

  private async buildBlockWithPending(
    pending: readonly PendingQRLTransaction[],
    options: QRLMineBlockOptions = {},
    stateManager: stateQrl.QRLStateManager,
  ): Promise<blockQrl.QRLBlock> {
    const latest = this.getLatestBlock()
    let cumulativeGasUsed = 0n
    const receipts = pending.map((entry, index) => {
      cumulativeGasUsed += entry.result.gasUsed
      return createQRLReceiptFromRunTxResult({
        result: entry.result,
        blockNumber: latest.header.number + 1n,
        transactionIndex: index,
        cumulativeGasUsed,
      })
    })
    const transactions = pending.map((entry) => entry.tx)
    const transactionsRoot = await blockQrl.genQRLTransactionsRoot(transactions)
    const receiptsRoot = await blockQrl.genQRLReceiptsRoot(receipts)
    const stateRoot = await stateManager.getStateRoot()

    const draftBlock = new blockQrl.QRLBlock({
      header: {
        parentHash: latest.hash(),
        number: latest.header.number + 1n,
        timestamp: options.timestamp ?? latest.header.timestamp + 1n,
        gasLimit: options.gasLimit ?? this.context?.gasLimit ?? latest.header.gasLimit,
        baseFee: options.baseFee ?? this.context?.baseFee ?? latest.header.baseFee,
        coinbase: options.coinbase ?? this.context?.coinbase ?? latest.header.coinbase,
        transactionsRoot,
        receiptsRoot,
        stateRoot,
      },
      transactions,
      receipts,
    })
    const blockHash = draftBlock.hash()
    let logIndexStart = 0
    const includedReceipts = receipts.map((receipt, index) => {
      const included = receipt.withInclusion({
        blockHash,
        blockNumber: draftBlock.header.number,
        transactionIndex: index,
        cumulativeGasUsed: receipt.cumulativeGasUsed,
        logIndexStart,
      })
      logIndexStart += receipt.logs.length
      return included
    })

    return new blockQrl.QRLBlock({
      header: draftBlock.header,
      transactions,
      receipts: includedReceipts,
    })
  }

  private ensurePendingStateManager(): stateQrl.QRLStateManager {
    if (this.pendingStateManager === undefined) {
      this.pendingStateManager = this.stateManager.shallowCopy()
      // Consume the time controls now: the pending block's header timestamp
      // is decided by the first transaction entering it.
      this.pendingBlockTimestamp = this.resolveNextBlockTimestamp()
    }
    return this.pendingStateManager
  }

  private ensurePendingEvm(stateManager: stateQrl.QRLStateManager): evmQrl.QRLEVM {
    if (this.pendingEvm === undefined) {
      this.pendingEvm = new evmQrl.QRLEVM({
        stateManager,
        consoleLogListener: this.emitConsoleLog,
        allowUnlimitedContractSize: this.allowUnlimitedContractSize,
      })
    }
    return this.pendingEvm
  }

  private indexBlock(block: blockQrl.QRLBlock): void {
    this.latestBlockHash = block.hash()
    this.blocksByNumber.set(qrlNumberKey(block.header.number), block)
    this.blocksByHash.set(qrlLookupKey(block.hash()), block)
  }
}

function createGenesisBlock(options: QRLLocalChainOptions): blockQrl.QRLBlock {
  return new blockQrl.QRLBlock({
    header: {
      number: 0n,
      timestamp: 0n,
      gasLimit: options.context?.gasLimit ?? 0n,
      baseFee: options.context?.baseFee ?? 0n,
      coinbase: options.context?.coinbase ?? qrl.QRLAddress.zero(),
      ...options.genesisHeader,
    },
  })
}

function nextBlockContext(
  context: QRLRunTxContext | undefined,
  latest: blockQrl.QRLBlock,
  nextTimestamp?: bigint,
): QRLRunTxContext {
  return {
    chainId: context?.chainId ?? 1n,
    baseFee: context?.baseFee ?? latest.header.baseFee,
    coinbase: context?.coinbase ?? latest.header.coinbase,
    blockNumber: latest.header.number + 1n,
    timestamp: context?.timestamp ?? nextTimestamp ?? latest.header.timestamp + 1n,
    gasLimit: context?.gasLimit ?? latest.header.gasLimit,
    noBaseFee: context?.noBaseFee ?? true,
  }
}
