import { keccak_256 } from '@noble/hashes/sha3.js'
import type { qrl as blockQrl } from '@theqrl/block'
import { qrl as evmQrl } from '@theqrl/evm'
import type { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { bytesToHex, hexToBytes, qrl } from '@theqrl/util'

import { type QRLRunTxContext } from './context.ts'
import { QRLLocalChain } from './localChain.ts'
import {
  formatQRLBlock,
  formatQRLLog,
  formatQRLReceipt,
  formatQRLTransaction,
  qrlData,
  qrlHash,
  qrlQuantity,
} from './providerFormat.ts'
import type {
  QRLLocalProviderOptions,
  QRLLocalProviderRequest,
  QRLProviderTransactionRequest,
} from './providerTypes.ts'
import { effectiveQrlGasPrice, runQRLTx } from './runTx.ts'
import { type QRLTraceFrame, createFrameCollector, createStructLogCollector } from './tracer.ts'

import type { PrefixedHexString } from '@theqrl/util'

const DEFAULT_GAS_LIMIT = 30_000_000n
const DEFAULT_CHAIN_ID = 1n

// Mirrors the free-form node-name string the real go-qrl node returns from
// web3_clientVersion.
const QRL_CLIENT_VERSION = 'QRLLocalProvider/qrljs'

export class QRLProviderError extends Error {
  public readonly code: number
  public readonly data?: unknown
  /**
   * Present on transaction-failure errors: the hash of the (mined) failed
   * transaction, so its receipt stays queryable after the throw.
   */
  public readonly transactionHash?: string

  public constructor(code: number, message: string, data?: unknown, transactionHash?: string) {
    super(message)
    this.name = 'QRLProviderError'
    this.code = code
    this.data = data
    this.transactionHash = transactionHash
  }
}

export class QRLLocalProvider {
  public readonly chain: QRLLocalChain
  private readonly defaultContext: QRLRunTxContext
  private readonly ready: Promise<void>
  private readonly throwOnTransactionFailures: boolean
  private readonly throwOnCallFailures: boolean
  private readonly allowUnlimitedContractSize?: boolean
  private readonly rawTransactionSigner?: txQrl.QRLSigner
  // Serializes every request: the chain, its state managers, and mining are
  // not safe for interleaved async access (concurrent sendTransaction calls
  // could otherwise both build "block 1" and overwrite each other).
  private requestQueue: Promise<unknown> = Promise.resolve()
  private readonly filters = new Map<string, QRLInstalledFilter>()
  private nextFilterId = 1n
  private readonly subscriptions = new Map<string, QRLSubscription>()
  private nextSubscriptionId = 1n
  private readonly onSubscriptionEvent?: (event: {
    subscription: string
    result: unknown
  }) => void
  private readonly filterNow: () => number
  private expiryTimer?: ReturnType<typeof setTimeout>
  // Head already reported through newHeads/logs subscriptions; blocks above
  // it are announced by the post-request sweep.
  private notifiedBlock: bigint | undefined

  public constructor(options: QRLLocalProviderOptions = {}) {
    this.defaultContext = options.defaultContext ?? { chainId: DEFAULT_CHAIN_ID, noBaseFee: true }
    this.throwOnTransactionFailures = options.throwOnTransactionFailures ?? true
    this.throwOnCallFailures = options.throwOnCallFailures ?? true
    this.allowUnlimitedContractSize = options.allowUnlimitedContractSize
    this.rawTransactionSigner = options.rawTransactionSigner
    this.onSubscriptionEvent = options.onSubscriptionEvent
    this.filterNow = options.filterNow ?? (() => Date.now())
    this.chain =
      options.chain ??
      new QRLLocalChain({
        context: this.defaultContext,
        automine: options.automine,
        consoleLogListener: options.onConsoleLog,
        allowUnlimitedContractSize: options.allowUnlimitedContractSize,
        genesisHeader:
          options.initialTimestamp === undefined
            ? undefined
            : { timestamp: options.initialTimestamp },
      })
    this.ready = this.initializeAccounts(options.accounts ?? [])
  }

  public async request(args: QRLLocalProviderRequest): Promise<unknown> {
    const result = this.requestQueue.then(() => this.handleRequest(args))
    // Subscription notifications for newly mined blocks are emitted inside
    // the queue, after the request that produced them and before the next
    // one — regardless of whether the request itself failed (a reverting
    // automined transaction still mines a block).
    this.requestQueue = result.then(
      () => this.notifyNewBlocks(),
      () => this.notifyNewBlocks(),
    )
    return result
  }

  private async handleRequest(args: QRLLocalProviderRequest): Promise<unknown> {
    await this.ready
    const params = args.params ?? []

    switch (args.method) {
      case 'qrl_blockNumber':
        expectParamCount(args.method, params, 0)
        return qrlQuantity(this.chain.getBlockNumber())
      case 'qrl_getBalance':
        return this.getBalance(params)
      case 'qrl_getTransactionCount':
        return this.getTransactionCount(params)
      case 'qrl_getCode':
        return this.getCode(params)
      case 'qrl_getStorageAt':
        return this.getStorageAt(params)
      case 'qrl_sendTransaction':
        return this.sendTransaction(params)
      case 'qrl_call':
        return this.call(params)
      case 'qrl_estimateGas':
        return this.estimateGas(params)
      case 'qrl_getTransactionByHash':
        return this.getTransactionByHash(params)
      case 'qrl_getTransactionReceipt':
        return this.getTransactionReceipt(params)
      case 'qrl_getLogs':
        return this.getLogs(params)
      case 'qrl_getBlockByNumber':
        return this.getBlockByNumber(params)
      case 'qrl_getBlockByHash':
        return this.getBlockByHash(params)
      case 'qrl_getBlockTransactionCountByNumber':
        return this.getBlockTransactionCountByNumber(params)
      case 'qrl_getBlockTransactionCountByHash':
        return this.getBlockTransactionCountByHash(params)
      case 'qrl_getTransactionByBlockNumberAndIndex':
        return this.getTransactionByBlockNumberAndIndex(params)
      case 'qrl_getTransactionByBlockHashAndIndex':
        return this.getTransactionByBlockHashAndIndex(params)
      case 'qrl_coinbase':
        expectParamCount(args.method, params, 0)
        return (
          this.defaultContext.coinbase ?? this.chain.getLatestBlock().header.coinbase
        ).toString()
      case 'qrl_mining':
        expectParamCount(args.method, params, 0)
        return false
      case 'qrl_syncing':
        expectParamCount(args.method, params, 0)
        return false
      // net_/web3_ compatibility: the real go-qrl node exposes these
      // namespaces, so tooling written against it works locally too.
      case 'net_version':
        expectParamCount(args.method, params, 0)
        return this.defaultContext.chainId.toString(10)
      case 'net_listening':
        expectParamCount(args.method, params, 0)
        return true
      case 'net_peerCount':
        expectParamCount(args.method, params, 0)
        return '0x0'
      case 'web3_clientVersion':
        expectParamCount(args.method, params, 0)
        return QRL_CLIENT_VERSION
      case 'web3_sha3':
        return this.webSha3(params)
      case 'qrl_snapshot':
        expectParamCount(args.method, params, 0)
        return qrlQuantity(await this.chain.snapshot())
      case 'qrl_revert':
        return this.revert(params)
      case 'qrl_mine':
        return this.mine(params)
      case 'qrl_increaseTime':
        return this.increaseTime(params)
      case 'qrl_setNextBlockTimestamp':
        return this.setNextBlockTimestamp(params)
      case 'debug_traceCall':
        return this.debugTraceCall(params)
      case 'debug_traceTransaction':
        return this.debugTraceTransaction(params)
      case 'qrl_newFilter':
        return this.newFilter(params)
      case 'qrl_newBlockFilter':
        expectParamCount(args.method, params, 0)
        return this.registerFilter({
          type: 'block',
          lastBlock: this.chain.getBlockNumber(),
          deadline: this.filterDeadline(),
        })
      case 'qrl_newPendingTransactionFilter':
        expectParamCount(args.method, params, 0)
        return this.registerFilter({
          type: 'pendingTx',
          reported: new Set(),
          deadline: this.filterDeadline(),
        })
      case 'qrl_getFilterChanges':
        return this.getFilterChanges(params)
      case 'qrl_getFilterLogs':
        return this.getFilterLogs(params)
      case 'qrl_uninstallFilter':
        return this.uninstallFilter(params)
      case 'qrl_pendingTransactions':
        expectParamCount(args.method, params, 0)
        return this.pendingTransactions()
      case 'qrl_sendRawTransaction':
        return this.sendRawTransaction(params)
      case 'qrl_subscribe':
        return this.subscribe(params)
      case 'qrl_unsubscribe':
        return this.unsubscribe(params)
      default:
        throw new QRLProviderError(-32601, `Unknown QRL provider method: ${args.method}`)
    }
  }

  private async initializeAccounts(accounts: NonNullable<QRLLocalProviderOptions['accounts']>) {
    for (const account of accounts) {
      if (account.balance !== undefined) {
        await this.chain.stateManager.setBalance(account.address, account.balance)
      }
      if (account.nonce !== undefined) {
        await this.chain.stateManager.setNonce(account.address, account.nonce)
      }
    }
  }

  private async getBalance(params: unknown[]): Promise<string> {
    expectParamRange('qrl_getBalance', params, 1, 2)
    const address = parseAddress(params[0])
    return qrlQuantity(await this.resolveStateManager(params[1], true).getBalance(address))
  }

  private async getTransactionCount(params: unknown[]): Promise<string> {
    expectParamRange('qrl_getTransactionCount', params, 1, 2)
    const address = parseAddress(params[0])
    return qrlQuantity(await this.resolveStateManager(params[1], true).getNonce(address))
  }

  private async getCode(params: unknown[]): Promise<string> {
    expectParamRange('qrl_getCode', params, 1, 2)
    const address = parseAddress(params[0])
    return qrlData(await this.resolveStateManager(params[1], true).getCode(address))
  }

  private async getStorageAt(params: unknown[]): Promise<string> {
    expectParamRange('qrl_getStorageAt', params, 2, 3)
    const address = parseAddress(params[0])
    const key = parseFixedBytes('QRL storage key', params[1], 32)
    return qrlData(await this.resolveStateManager(params[2], true).getStorage(address, key))
  }

  private async sendTransaction(params: unknown[]): Promise<string> {
    expectParamCount('qrl_sendTransaction', params, 1)
    const request = parseTransactionRequest(params[0])
    const sender = parseAddress(request.from)
    const tx = await this.createTransaction(request, sender, this.chain.getPendingStateManager())
    return this.submitTransaction(tx, sender)
  }

  private async sendRawTransaction(params: unknown[]): Promise<string> {
    expectParamCount('qrl_sendRawTransaction', params, 1)
    const signer = this.rawTransactionSigner
    if (signer === undefined) {
      throw new QRLProviderError(
        -32000,
        'qrl_sendRawTransaction requires a raw transaction signer; none is configured on this provider',
      )
    }

    let tx: txQrl.QRLDynamicFeeTransaction
    try {
      tx = txQrl.QRLDynamicFeeTransaction.fromSerialized(parseOptionalData(params[0] as string))
    } catch (error) {
      throw invalidParams(`invalid raw transaction: ${(error as Error).message}`)
    }

    if (tx.chainId !== this.defaultContext.chainId) {
      throw new QRLProviderError(
        -32000,
        `QRL transaction chain id ${tx.chainId} does not match the network chain id ${this.defaultContext.chainId}`,
      )
    }

    let verified = false
    try {
      verified = await signer.verify(tx)
    } catch {
      // Malformed descriptors, signatures, and public keys are all invalid
      // authentication, regardless of the concrete signer implementation.
    }
    if (!verified) {
      throw new QRLProviderError(-32000, 'QRL transaction signature verification failed')
    }

    let sender: qrl.QRLAddress
    try {
      sender = await signer.sender(tx)
    } catch {
      throw new QRLProviderError(-32000, 'QRL transaction sender derivation failed')
    }

    // Nonce is fixed inside the signed payload; a stale nonce (including a
    // replay of an already-mined transaction) must be rejected here.
    const expectedNonce = await this.chain.getPendingStateManager().getNonce(sender)
    if (tx.nonce !== expectedNonce) {
      throw new QRLProviderError(
        -32000,
        `QRL transaction nonce ${tx.nonce} does not match the expected nonce ${expectedNonce}`,
      )
    }

    return this.submitTransaction(tx, sender)
  }

  private async submitTransaction(
    tx: txQrl.QRLDynamicFeeTransaction,
    sender: qrl.QRLAddress,
  ): Promise<string> {
    const result = await this.chain.runTx({ tx, sender })
    const hash = qrlHash(result.transaction.hash())

    // newPendingTransactions fires when the transaction enters the pool —
    // also on the automine path, where it is mined in the same request
    // (matching go-qrl, where pool admission always notifies).
    this.emitPendingTransaction(result.transaction, hash, sender)

    // Reporting layer only: the transaction IS mined and its receipt stays
    // queryable through the hash carried on the error. Applies to the
    // automine path, where the outcome is known synchronously; with manual
    // mining the failure is only visible in the receipt.
    if (
      this.throwOnTransactionFailures &&
      result.block !== undefined &&
      result.runTxResult.status === 0
    ) {
      throw new QRLProviderError(
        -32000,
        result.runTxResult.executionError?.message ?? 'QRL transaction failed',
        qrlData(result.runTxResult.returnValue),
        hash,
      )
    }

    return hash
  }

  private async estimateGas(params: unknown[]): Promise<string> {
    expectParamRange('qrl_estimateGas', params, 1, 2)
    return this.chain.suppressConsoleLogs(() => this.estimateGasUnsuppressed(params))
  }

  private async estimateGasUnsuppressed(params: unknown[]): Promise<string> {
    const request = parseTransactionRequest(params[0])
    const stateManager = this.resolveStateManager(params[1], true)
    const evm =
      stateManager === this.chain.stateManager
        ? this.chain.evm
        : new evmQrl.QRLEVM({
            stateManager,
            allowUnlimitedContractSize: this.allowUnlimitedContractSize,
          })

    const sender = parseAddress(request.from)
    const requestedGas = parseOptionalGasLimit(request)
    const latest = this.chain.getLatestBlock()
    const blockGasLimit = this.defaultContext.gasLimit ?? latest.header.gasLimit
    const upperBound = requestedGas ?? blockGasLimit

    if (upperBound === 0n) {
      throw new QRLProviderError(-32000, 'QRL gas estimation failed: gas limit is zero')
    }

    if (!(await this.canExecuteWithGas(request, sender, upperBound, stateManager, evm))) {
      throw new QRLProviderError(-32000, 'QRL gas estimation failed')
    }

    let low = 0n
    let high = upperBound
    while (low + 1n < high) {
      const mid = (low + high) / 2n
      if (await this.canExecuteWithGas(request, sender, mid, stateManager, evm)) {
        high = mid
      } else {
        low = mid
      }
    }

    return qrlQuantity(high)
  }

  private async canExecuteWithGas(
    request: QRLProviderTransactionRequest,
    sender: qrl.QRLAddress,
    gasLimit: bigint,
    stateManager: stateQrl.QRLStateManager,
    evm: evmQrl.QRLEVM,
  ): Promise<boolean> {
    const tx = await this.createTransaction(
      { ...request, gas: gasLimit, gasLimit: undefined },
      sender,
      stateManager,
    )
    await stateManager.checkpoint()
    try {
      const result = await runQRLTx({
        tx,
        sender,
        stateManager,
        evm,
        context: this.nextExecutionContext(),
        skipBalance: true,
        skipNonce: true,
      })
      return result.executionError === undefined
    } catch {
      return false
    } finally {
      await stateManager.revert()
    }
  }

  private nextExecutionContext(): QRLRunTxContext {
    const latest = this.chain.getLatestBlock()
    return {
      ...this.defaultContext,
      blockNumber: latest.header.number + 1n,
      // The transaction being estimated will land in the NEXT block;
      // honoring qrl_increaseTime / qrl_setNextBlockTimestamp keeps
      // estimation consistent with execution.
      timestamp: this.defaultContext.timestamp ?? this.chain.peekNextBlockTimestamp(),
      gasLimit: this.defaultContext.gasLimit ?? latest.header.gasLimit,
      baseFee: this.defaultContext.baseFee ?? latest.header.baseFee,
      coinbase: this.defaultContext.coinbase ?? latest.header.coinbase,
    }
  }

  private async call(params: unknown[]): Promise<string> {
    expectParamRange('qrl_call', params, 1, 2)
    const request = parseTransactionRequest(params[0])
    if (request.to === undefined) {
      throw invalidParams('qrl_call requires a QRL to address')
    }
    const stateManager = this.resolveStateManager(params[1], true)

    const sender = parseAddress(request.from)
    const tx = await this.createTransaction(request, sender, stateManager)
    const latest = this.chain.getLatestBlock()
    const baseFee = this.defaultContext.baseFee ?? latest.header.baseFee
    const gasPrice = effectiveQrlGasPrice(tx, {
      chainId: tx.chainId,
      baseFee,
      coinbase: this.defaultContext.coinbase ?? latest.header.coinbase,
      blockNumber: latest.header.number,
      timestamp: this.defaultContext.timestamp ?? latest.header.timestamp,
      gasLimit: this.defaultContext.gasLimit ?? latest.header.gasLimit,
      noBaseFee: this.defaultContext.noBaseFee ?? true,
    })

    const evm =
      stateManager === this.chain.stateManager
        ? this.chain.evm
        : new evmQrl.QRLEVM({
            stateManager,
            consoleLogListener: this.chain.consoleLogEmitter,
            allowUnlimitedContractSize: this.allowUnlimitedContractSize,
          })

    await stateManager.checkpoint()
    try {
      if (tx.value > 0n) {
        await stateManager.subBalance(sender, tx.value)
        await stateManager.addBalance(tx.to!, tx.value)
      }

      const result = await evm.runCall({
        to: tx.to!,
        caller: sender,
        origin: sender,
        data: tx.data,
        value: tx.value,
        gasLimit: tx.gasLimit,
        context: {
          coinbase: this.defaultContext.coinbase ?? latest.header.coinbase,
          blockNumber: latest.header.number,
          timestamp: this.defaultContext.timestamp ?? latest.header.timestamp,
          gasLimit: this.defaultContext.gasLimit ?? latest.header.gasLimit,
          chainId: tx.chainId,
          baseFee,
          gasPrice,
        },
      })
      if (result.exceptionError !== undefined && this.throwOnCallFailures) {
        throw new QRLProviderError(
          -32000,
          result.exceptionError.message,
          qrlData(result.returnValue),
        )
      }
      return qrlData(result.returnValue)
    } finally {
      await stateManager.revert()
    }
  }

  private async getTransactionByHash(params: unknown[]): Promise<unknown> {
    expectParamCount('qrl_getTransactionByHash', params, 1)
    const hash = parseHash(params[0])
    const indexed = this.chain.getIndexedTransaction(hash)
    if (indexed === undefined) {
      return null
    }
    const receipt = this.chain.getReceipt(hash)
    const block =
      receipt?.blockNumber === undefined
        ? undefined
        : this.chain.getBlockByNumber(receipt.blockNumber)
    return formatQRLTransaction(
      indexed.tx,
      block,
      receipt?.transactionIndex,
      receipt?.from ?? indexed.sender,
    )
  }

  private async getTransactionReceipt(params: unknown[]): Promise<unknown> {
    expectParamCount('qrl_getTransactionReceipt', params, 1)
    const receipt = this.chain.getReceipt(parseHash(params[0]))
    return receipt === undefined ? null : formatQRLReceipt(receipt)
  }

  private async getLogs(params: unknown[]): Promise<unknown[]> {
    expectParamCount('qrl_getLogs', params, 1)
    const filter = parseLogFilter(params[0])
    const logs: blockQrl.QRLLog[] = []

    if (filter.blockHash !== undefined) {
      const block = this.chain.getBlockByHash(filter.blockHash)
      return block === undefined
        ? []
        : collectMatchingLogs(block, filter).map((log) => formatQRLLog(log))
    }

    const latest = this.chain.getBlockNumber()
    const fromBlock = resolveLogFilterBlock(filter.fromBlock, 0n, latest)
    const toBlock =
      filter.toBlock === undefined && filter.fromBlock === 'pending'
        ? { number: latest + 1n, includesPending: true }
        : resolveLogFilterBlock(filter.toBlock, latest, latest)
    if (fromBlock.number > toBlock.number) {
      return []
    }

    for (let blockNumber = fromBlock.number; blockNumber <= toBlock.number; blockNumber++) {
      if (blockNumber > latest) {
        break
      }
      const block = this.chain.getBlockByNumber(blockNumber)
      if (block !== undefined) {
        logs.push(...collectMatchingLogs(block, filter))
      }
    }

    if (toBlock.includesPending && fromBlock.number <= latest + 1n) {
      logs.push(...collectMatchingLogs(await this.chain.getPendingBlock(), filter))
    }

    return logs.map((log) => formatQRLLog(log))
  }

  private async getBlockByNumber(params: unknown[]): Promise<unknown> {
    expectParamRange('qrl_getBlockByNumber', params, 1, 2)
    const block = await this.resolveBlock(params[0])
    return block === undefined ? null : formatQRLBlock(block, parseIncludeTransactions(params[1]))
  }

  private async getBlockByHash(params: unknown[]): Promise<unknown> {
    expectParamRange('qrl_getBlockByHash', params, 1, 2)
    const block = this.chain.getBlockByHash(parseHash(params[0]))
    return block === undefined ? null : formatQRLBlock(block, parseIncludeTransactions(params[1]))
  }

  private async getBlockTransactionCountByNumber(params: unknown[]): Promise<unknown> {
    expectParamCount('qrl_getBlockTransactionCountByNumber', params, 1)
    const block = await this.resolveBlock(params[0])
    return block === undefined ? null : qrlQuantity(BigInt(block.transactions.length))
  }

  private async getBlockTransactionCountByHash(params: unknown[]): Promise<unknown> {
    expectParamCount('qrl_getBlockTransactionCountByHash', params, 1)
    const block = this.chain.getBlockByHash(parseHash(params[0]))
    return block === undefined ? null : qrlQuantity(BigInt(block.transactions.length))
  }

  private async getTransactionByBlockNumberAndIndex(params: unknown[]): Promise<unknown> {
    expectParamCount('qrl_getTransactionByBlockNumberAndIndex', params, 2)
    const block = await this.resolveBlock(params[0])
    return this.transactionAtIndex(block, params[1])
  }

  private async getTransactionByBlockHashAndIndex(params: unknown[]): Promise<unknown> {
    expectParamCount('qrl_getTransactionByBlockHashAndIndex', params, 2)
    const block = this.chain.getBlockByHash(parseHash(params[0]))
    return this.transactionAtIndex(block, params[1])
  }

  private transactionAtIndex(block: blockQrl.QRLBlock | undefined, rawIndex: unknown): unknown {
    if (block === undefined) {
      return null
    }
    const index = Number(parseQuantity(rawIndex, 'transaction index'))
    const tx = block.transactions[index]
    if (tx === undefined) {
      return null
    }
    return formatQRLTransaction(tx, block, index, block.receipts[index]?.from)
  }

  private async webSha3(params: unknown[]): Promise<string> {
    expectParamCount('web3_sha3', params, 1)
    // go-qrl's web3_sha3 applies keccak-256 to the hex-decoded input
    // (node/api.go: crypto.Keccak256).
    return qrlData(keccak_256(parseOptionalData(params[0] as string | Uint8Array)))
  }

  private async revert(params: unknown[]): Promise<boolean> {
    expectParamCount('qrl_revert', params, 1)

    // go-qrl re-emits logs of reorged-out blocks with `removed: true`. The
    // snapshot height bounds the capture to exactly the blocks the revert
    // will discard — no full-chain scan.
    const snapshotId = parseQuantity(params[0], 'snapshot id')
    const hasLogSubscriptions = [...this.subscriptions.values()].some(
      (subscription) => subscription.type === 'logs',
    )
    const snapshotHeight = this.chain.getSnapshotBlockNumber(snapshotId)
    const removedBlocks: Array<{ number: bigint; block: blockQrl.QRLBlock }> = []
    if (hasLogSubscriptions && snapshotHeight !== undefined) {
      const preRevertLatest = this.chain.getBlockNumber()
      for (let number = snapshotHeight + 1n; number <= preRevertLatest; number++) {
        const block = this.chain.getBlockByNumber(number)
        if (block !== undefined) {
          removedBlocks.push({ number, block })
        }
      }
    }

    const reverted = await this.chain.revert(snapshotId)
    if (reverted) {
      for (const { number, block } of removedBlocks) {
        for (const [id, subscription] of this.subscriptions) {
          if (subscription.type !== 'logs') {
            continue
          }
          if (subscription.fromBound !== undefined && number < subscription.fromBound) {
            continue
          }
          if (subscription.toBound !== undefined && number > subscription.toBound) {
            continue
          }
          for (const log of collectMatchingLogs(block, subscription.criteria)) {
            this.emit(id, { ...formatQRLLog(log), removed: true })
          }
        }
      }
    }
    if (reverted) {
      // Filter cursors beyond the new head would otherwise swallow the
      // first blocks mined after the revert.
      const latest = this.chain.getBlockNumber()
      for (const filter of this.filters.values()) {
        if (filter.type === 'block' && filter.lastBlock > latest) {
          filter.lastBlock = latest
        } else if (filter.type === 'log' && filter.nextBlock > latest + 1n) {
          filter.nextBlock = maxBigInt(filter.minimumBlock, latest + 1n)
        } else if (filter.type === 'pendingTx') {
          filter.reported.clear()
        }
      }
    }
    return reverted
  }

  private async mine(params: unknown[]): Promise<string> {
    expectParamRange('qrl_mine', params, 0, 1)
    const options = params[0]
    if (options !== undefined && !isRecord(options)) {
      throw invalidParams('qrl_mine options must be an object')
    }
    const block = await this.chain.mineBlock(
      options === undefined
        ? undefined
        : {
            timestamp: optionalRecordQuantity(options, 'timestamp'),
            gasLimit: optionalRecordQuantity(options, 'gasLimit'),
            baseFee: optionalRecordQuantity(options, 'baseFee'),
            coinbase: options.coinbase === undefined ? undefined : parseAddress(options.coinbase),
          },
    )
    return qrlHash(block.hash())
  }

  // These two RPC calls are exceptions: they return decimal strings, not hex
  // quantities, matching the upstream evm_increaseTime and
  // evm_setNextBlockTimestamp behavior.
  private async increaseTime(params: unknown[]): Promise<string> {
    expectParamCount('qrl_increaseTime', params, 1)
    const seconds = parseQuantity(params[0], 'seconds')
    try {
      return this.chain.increaseTime(seconds).toString(10)
    } catch (error) {
      throw invalidParams((error as Error).message)
    }
  }

  private async setNextBlockTimestamp(params: unknown[]): Promise<string> {
    expectParamCount('qrl_setNextBlockTimestamp', params, 1)
    const timestamp = parseQuantity(params[0], 'timestamp')
    try {
      this.chain.setNextBlockTimestamp(timestamp)
    } catch (error) {
      throw invalidParams((error as Error).message)
    }
    return timestamp.toString(10)
  }

  private async debugTraceCall(params: unknown[]): Promise<unknown> {
    expectParamRange('debug_traceCall', params, 1, 3)
    const request = parseTransactionRequest(params[0])
    const config = parseTraceConfig(params[2])
    // Historical block tags are not supported (only the pending/latest
    // state is materialized); resolveStateManager rejects anything else
    // instead of silently tracing the wrong state.
    const stateManager = this.resolveStateManager(params[1], true)
    const pendingContext = params[1] === 'pending'

    const collector = createStructLogCollector(config)
    const outcome = await this.executeTracedCall(
      request,
      collector.listener,
      stateManager,
      pendingContext,
    )
    return collector.finish(outcome, { gasLimit: outcome.gasLimit, gasUsed: outcome.gasUsed })
  }

  private async debugTraceTransaction(params: unknown[]): Promise<unknown> {
    expectParamRange('debug_traceTransaction', params, 1, 2)
    const hash = parseHash(params[0])
    const config = parseTraceConfig(params[1])

    const collector = createStructLogCollector(config)
    const outcome = await this.replayTransaction(hash, collector.listener)
    return collector.finish(outcome, { gasLimit: outcome.gasLimit, gasUsed: outcome.gasUsed })
  }

  /**
   * Programmatic call-tree tracing for tooling (e.g. Hardhat stack traces):
   * executes the call against the latest state under the frame collector and
   * returns the root frame of the call tree.
   */
  public async traceCallFrames(
    request: QRLProviderTransactionRequest,
    blockTag?: unknown,
  ): Promise<QRLTraceFrame> {
    await this.ready
    if (request.to === undefined) {
      throw invalidParams('traceCallFrames requires a QRL to address')
    }
    const root: QRLTraceFrame = {
      kind: 'call',
      depth: 0,
      target: parseAddress(request.to),
      from: parseAddress(request.from),
      input: parseOptionalData(request.data),
      value: parseOptionalQuantity(request.value, 0n, 'value'),
      gasLimit: 0n,
      steps: [],
      children: [],
    }
    const collector = createFrameCollector(root)
    const stateManager = this.resolveStateManager(blockTag, true)
    const outcome = await this.executeTracedCall(
      request,
      collector.listener,
      stateManager,
      blockTag === 'pending',
    )
    root.returnValue = outcome.returnValue
    root.gasLimit = outcome.gasLimit
    root.gasUsed = outcome.gasUsed
    root.errorMessage = outcome.failed ? (outcome.errorMessage ?? 'execution failed') : undefined
    root.traceError = collector.lastError?.message
    return root
  }

  /**
   * Replays the upper-bound execution used by qrl_estimateGas. Unlike a plain
   * call trace this supports contract creation and preserves pending/latest
   * state plus next-block execution context.
   */
  public async traceEstimateGasFrames(
    request: QRLProviderTransactionRequest,
    blockTag?: unknown,
  ): Promise<QRLTraceFrame> {
    await this.ready
    const stateManager = this.resolveStateManager(blockTag, true)
    const sender = parseAddress(request.from)
    const requestedGas = parseOptionalGasLimit(request)
    const latest = this.chain.getLatestBlock()
    const gasLimit = requestedGas ?? this.defaultContext.gasLimit ?? latest.header.gasLimit
    const tx = await this.createTransaction(
      { ...request, gas: gasLimit, gasLimit: undefined },
      sender,
      stateManager,
    )
    const root: QRLTraceFrame = {
      kind: tx.to === undefined ? 'create' : 'call',
      depth: 0,
      target: tx.to,
      from: sender,
      input: tx.data,
      value: tx.value,
      gasLimit: tx.gasLimit,
      code: tx.to === undefined ? new Uint8Array(tx.data) : undefined,
      steps: [],
      children: [],
    }
    const collector = createFrameCollector(root)
    const tracedState = stateManager.shallowCopy()
    await tracedState.checkpoint()
    try {
      const evm = new evmQrl.QRLEVM({
        stateManager: tracedState,
        traceListener: collector.listener,
        allowUnlimitedContractSize: this.allowUnlimitedContractSize,
      })
      const result = await runQRLTx({
        tx,
        sender,
        stateManager: tracedState,
        evm,
        context: this.nextExecutionContext(),
        skipBalance: true,
        skipNonce: true,
      })
      root.returnValue = result.returnValue
      root.gasUsed = result.gasUsed
      root.createdAddress = result.createdAddress
      root.errorMessage = result.executionError?.message
    } catch (error) {
      root.errorMessage = error instanceof Error ? error.message : String(error)
    } finally {
      await tracedState.revert()
    }
    root.traceError = collector.lastError?.message
    return root
  }

  /** Programmatic call-tree tracing of a mined transaction (replay). */
  public async traceTransactionFrames(hash: string | Uint8Array): Promise<QRLTraceFrame> {
    await this.ready
    const txHash = typeof hash === 'string' ? parseHash(hash) : hash
    const indexed = this.chain.getIndexedTransaction(txHash)
    if (indexed === undefined) {
      throw new QRLProviderError(-32000, 'QRL transaction not found')
    }
    const root: QRLTraceFrame = {
      kind: indexed.tx.to === undefined ? 'create' : 'call',
      depth: 0,
      target: indexed.tx.to,
      from: indexed.sender,
      input: indexed.tx.data,
      value: indexed.tx.value,
      gasLimit: indexed.tx.gasLimit,
      code: indexed.tx.to === undefined ? new Uint8Array(indexed.tx.data) : undefined,
      steps: [],
      children: [],
    }
    const collector = createFrameCollector(root)
    const outcome = await this.replayTransaction(txHash, collector.listener)
    root.returnValue = outcome.returnValue
    root.gasUsed = outcome.gasUsed
    root.errorMessage = outcome.failed ? (outcome.errorMessage ?? 'execution failed') : undefined
    root.traceError = collector.lastError?.message
    return root
  }

  /**
   * Executes a call against a copy of the latest state with the given trace
   * listener attached. Console logging stays silent during traces.
   */
  private async executeTracedCall(
    request: QRLProviderTransactionRequest,
    listener: evmQrl.QRLTraceListener,
    baseStateManager?: stateQrl.QRLStateManager,
    pendingContext: boolean = false,
  ): Promise<TracedOutcome> {
    if (request.to === undefined) {
      throw invalidParams('debug_traceCall requires a QRL to address')
    }
    const stateManager = (baseStateManager ?? this.chain.stateManager).shallowCopy()
    const sender = parseAddress(request.from)
    const tx = await this.createTransaction(request, sender, stateManager)
    const latest = this.chain.getLatestBlock()
    const baseFee = this.defaultContext.baseFee ?? latest.header.baseFee
    const context = {
      chainId: tx.chainId,
      baseFee,
      coinbase: this.defaultContext.coinbase ?? latest.header.coinbase,
      // The pending tag traces against the block being assembled, so it
      // gets the NEXT block's number and timestamp.
      blockNumber: pendingContext ? latest.header.number + 1n : latest.header.number,
      timestamp:
        this.defaultContext.timestamp ??
        (pendingContext ? this.chain.peekNextBlockTimestamp() : latest.header.timestamp),
      gasLimit: this.defaultContext.gasLimit ?? latest.header.gasLimit,
      gasPrice: effectiveQrlGasPrice(tx, {
        chainId: tx.chainId,
        baseFee,
        coinbase: this.defaultContext.coinbase ?? latest.header.coinbase,
        blockNumber: latest.header.number,
        timestamp: this.defaultContext.timestamp ?? latest.header.timestamp,
        gasLimit: this.defaultContext.gasLimit ?? latest.header.gasLimit,
        noBaseFee: this.defaultContext.noBaseFee ?? true,
      }),
    }

    const evm = new evmQrl.QRLEVM({
      stateManager,
      traceListener: listener,
      allowUnlimitedContractSize: this.allowUnlimitedContractSize,
    })

    if (tx.value > 0n) {
      await stateManager.subBalance(sender, tx.value)
      await stateManager.addBalance(tx.to!, tx.value)
    }

    const result = await evm.runCall({
      to: tx.to!,
      caller: sender,
      origin: sender,
      data: tx.data,
      value: tx.value,
      gasLimit: tx.gasLimit,
      context,
    })

    return {
      gasUsed: result.gasUsed,
      gasLimit: tx.gasLimit,
      returnValue: result.returnValue,
      failed: result.exceptionError !== undefined,
      errorMessage: result.exceptionError?.message,
    }
  }

  /**
   * Re-executes a mined transaction on the retained pre-block state, running
   * the transactions that preceded it in its block first, and attaches the
   * trace listener only to the target transaction.
   */
  private async replayTransaction(
    txHash: Uint8Array,
    listener: evmQrl.QRLTraceListener,
  ): Promise<TracedOutcome> {
    const receipt = this.chain.getReceipt(txHash)
    if (receipt?.blockHash === undefined) {
      throw new QRLProviderError(-32000, 'QRL transaction not found or not mined')
    }
    const block = this.chain.getBlockByHash(receipt.blockHash)
    if (block === undefined) {
      throw new QRLProviderError(-32000, 'QRL block not found for transaction')
    }
    const stateBefore = this.chain.getStateBefore(block.hash())
    if (stateBefore === undefined) {
      throw new QRLProviderError(
        -32000,
        'QRL historical state for the block is not retained; cannot replay the transaction',
      )
    }

    const state = stateBefore.shallowCopy()
    for (const tx of block.transactions) {
      const indexed = this.chain.getIndexedTransaction(tx.hash())
      if (indexed === undefined) {
        throw new QRLProviderError(-32000, 'QRL block transaction is not indexed')
      }
      const isTarget = qrlHash(tx.hash()) === qrlHash(txHash)
      const evm = new evmQrl.QRLEVM({
        stateManager: state,
        traceListener: isTarget ? listener : undefined,
        allowUnlimitedContractSize: this.allowUnlimitedContractSize,
      })
      const result = await runQRLTx({
        tx,
        sender: indexed.sender,
        stateManager: state,
        evm,
        context: {
          chainId: tx.chainId,
          baseFee: block.header.baseFee,
          coinbase: block.header.coinbase,
          blockNumber: block.header.number,
          timestamp: block.header.timestamp,
          gasLimit: block.header.gasLimit,
          noBaseFee: this.defaultContext.noBaseFee ?? true,
        },
      })
      if (isTarget) {
        return {
          gasUsed: result.gasUsed,
          gasLimit: tx.gasLimit,
          returnValue: result.returnValue,
          failed: result.status === 0,
          errorMessage: result.executionError?.message,
        }
      }
    }

    throw new QRLProviderError(-32000, 'QRL transaction not found in its block')
  }

  private registerFilter(filter: QRLInstalledFilter): string {
    this.sweepExpiredFilters()
    const id = qrlQuantity(this.nextFilterId++)
    this.filters.set(id, filter)
    this.scheduleFilterSweep()
    return id
  }

  private filterDeadline(): number {
    return this.filterNow() + QRL_FILTER_DEADLINE_MS
  }

  private sweepExpiredFilters(): void {
    const now = this.filterNow()
    for (const [id, filter] of this.filters) {
      if (filter.deadline <= now) {
        this.filters.delete(id)
      }
    }
  }

  /** Number of currently installed polling filters (diagnostics/tests). */
  public installedFilterCount(): number {
    return this.filters.size
  }

  // A single timer frees abandoned filters even when the client never
  // performs another filter operation. Re-armed for the earliest deadline;
  // unref'd so it never keeps the process alive.
  private scheduleFilterSweep(): void {
    if (this.expiryTimer !== undefined) {
      clearTimeout(this.expiryTimer)
      this.expiryTimer = undefined
    }
    let earliest: number | undefined
    for (const filter of this.filters.values()) {
      if (earliest === undefined || filter.deadline < earliest) {
        earliest = filter.deadline
      }
    }
    if (earliest === undefined) {
      return
    }
    const delay = Math.max(0, earliest - this.filterNow())
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = undefined
      this.sweepExpiredFilters()
      this.scheduleFilterSweep()
    }, delay)
    this.expiryTimer.unref?.()
  }

  private async subscribe(params: unknown[]): Promise<string> {
    expectParamRange('qrl_subscribe', params, 1, 2)
    if (this.onSubscriptionEvent === undefined) {
      // -32601 (method not found), matching what go-qrl reports when the
      // transport has no notification support.
      throw new QRLProviderError(
        -32601,
        'qrl_subscribe requires a transport with push notification support',
      )
    }

    let subscription: QRLSubscription
    switch (params[0]) {
      case 'newHeads':
        expectParamRange('qrl_subscribe', params, 1, 1)
        subscription = { type: 'newHeads' }
        break
      case 'newPendingTransactions':
        if (params.length === 2 && typeof params[1] !== 'boolean') {
          throw invalidParams('qrl_subscribe newPendingTransactions flag must be a boolean')
        }
        subscription = { type: 'newPendingTransactions', fullObjects: params[1] === true }
        break
      case 'logs': {
        const criteria = params.length === 2 ? parseLogFilter(params[1]) : parseLogFilter({})
        if (criteria.blockHash !== undefined) {
          throw invalidParams('qrl_subscribe logs criteria cannot include blockHash')
        }
        // go-qrl enforces the range on live subscriptions: only
        // (number, number) with from <= to, (number, latest), and
        // (latest, latest) are accepted.
        const from = parseSubscriptionBound(criteria.fromBlock, 'fromBlock')
        const to = parseSubscriptionBound(criteria.toBlock, 'toBlock')
        if (from.kind === 'latest' && to.kind === 'number') {
          throw invalidParams('qrl_subscribe logs: invalid block range')
        }
        if (from.kind === 'number' && to.kind === 'number' && from.value > to.value) {
          throw invalidParams('qrl_subscribe logs fromBlock cannot be greater than toBlock')
        }
        subscription = {
          type: 'logs',
          criteria,
          fromBound: from.kind === 'number' ? from.value : undefined,
          toBound: to.kind === 'number' ? to.value : undefined,
        }
        break
      }
      default:
        throw invalidParams(`Unsupported qrl_subscribe type: ${String(params[0])}`)
    }

    // Announce only blocks mined AFTER this point.
    if (this.notifiedBlock === undefined) {
      this.notifiedBlock = this.chain.getBlockNumber()
    }
    const id = qrlQuantity(this.nextSubscriptionId++)
    this.subscriptions.set(id, subscription)
    return id
  }

  private async unsubscribe(params: unknown[]): Promise<boolean> {
    expectParamCount('qrl_unsubscribe', params, 1)
    if (typeof params[0] !== 'string') {
      throw invalidParams('qrl_unsubscribe subscription id must be a string')
    }
    return this.subscriptions.delete(params[0])
  }

  private emit(subscription: string, result: unknown): void {
    try {
      this.onSubscriptionEvent?.({ subscription, result })
    } catch {
      // A faulty transport listener must never break request handling.
    }
  }

  private emitPendingTransaction(
    tx: txQrl.QRLDynamicFeeTransaction,
    hash: string,
    sender: qrl.QRLAddress,
  ): void {
    for (const [id, subscription] of this.subscriptions) {
      if (subscription.type !== 'newPendingTransactions') {
        continue
      }
      if (!subscription.fullObjects) {
        this.emit(id, hash)
        continue
      }
      const formatted = formatQRLTransaction(tx, undefined, undefined, sender) as unknown as Record<
        string,
        unknown
      >
      formatted.blockHash = null
      formatted.blockNumber = null
      formatted.transactionIndex = null
      this.emit(id, formatted)
    }
  }

  /**
   * Post-request sweep: announces every block mined since the last sweep to
   * newHeads and logs subscriptions. Runs inside the request queue, so
   * announcements are ordered with request handling. A revert moving the
   * head backwards just resets the cursor (no retro-notifications).
   */
  private async notifyNewBlocks(): Promise<void> {
    if (this.subscriptions.size === 0) {
      this.notifiedBlock = undefined
      return
    }
    const latest = this.chain.getBlockNumber()
    if (this.notifiedBlock === undefined || this.notifiedBlock > latest) {
      this.notifiedBlock = latest
      return
    }

    for (let number = this.notifiedBlock + 1n; number <= latest; number++) {
      const block = this.chain.getBlockByNumber(number)
      if (block === undefined) {
        continue
      }
      for (const [id, subscription] of this.subscriptions) {
        if (subscription.type === 'newHeads') {
          // go-qrl notifies with the block HEADER (hash included), not the
          // full block body.
          this.emit(id, block.header.toJSON())
        } else if (subscription.type === 'logs') {
          if (subscription.fromBound !== undefined && number < subscription.fromBound) {
            continue
          }
          if (subscription.toBound !== undefined && number > subscription.toBound) {
            continue
          }
          for (const log of collectMatchingLogs(block, subscription.criteria)) {
            this.emit(id, formatQRLLog(log))
          }
        }
      }
    }
    this.notifiedBlock = latest
  }

  private async newFilter(params: unknown[]): Promise<string> {
    expectParamCount('qrl_newFilter', params, 1)
    const criteria = parseLogFilter(params[0])
    if (criteria.blockHash !== undefined) {
      throw invalidParams('qrl_newFilter does not support blockHash criteria')
    }
    const latest = this.chain.getBlockNumber()
    const nextBlock = resolveInstalledFilterStart(criteria.fromBlock, latest)
    return this.registerFilter({
      type: 'log',
      criteria,
      minimumBlock: resolveInstalledFilterMinimum(criteria.fromBlock),
      nextBlock,
      deadline: this.filterDeadline(),
    })
  }

  private lookupFilter(params: unknown[], method: string): QRLInstalledFilter {
    expectParamCount(method, params, 1)
    if (typeof params[0] !== 'string') {
      throw invalidParams(`${method} filter id must be a string`)
    }
    this.sweepExpiredFilters()
    const filter = this.filters.get(params[0])
    if (filter === undefined) {
      throw new QRLProviderError(-32000, 'QRL filter not found')
    }
    // Polling counts as activity: refresh the inactivity deadline.
    filter.deadline = this.filterDeadline()
    this.scheduleFilterSweep()
    return filter
  }

  private async getFilterChanges(params: unknown[]): Promise<unknown[]> {
    const filter = this.lookupFilter(params, 'qrl_getFilterChanges')
    const latest = this.chain.getBlockNumber()

    if (filter.type === 'block') {
      // A revert can move the head below the filter cursor; clamp so the
      // filter resumes from the new head instead of scanning nothing.
      if (filter.lastBlock > latest) {
        filter.lastBlock = latest
      }
      const hashes: string[] = []
      for (let number = filter.lastBlock + 1n; number <= latest; number++) {
        const block = this.chain.getBlockByNumber(number)
        if (block !== undefined) {
          hashes.push(qrlHash(block.hash()))
        }
      }
      filter.lastBlock = latest
      return hashes
    }

    if (filter.type === 'pendingTx') {
      const pending = await this.chain.getPendingBlock()
      const fresh: string[] = []
      const current = new Set<string>()
      for (const tx of pending.transactions) {
        const hash = qrlHash(tx.hash())
        current.add(hash)
        if (!filter.reported.has(hash)) {
          fresh.push(hash)
        }
      }
      // Keep only hashes that are still pending. This bounds filter state by
      // the current pool size and lets a legitimately reintroduced hash be
      // reported again after it has left the pool.
      filter.reported = current
      return fresh
    }

    const toBlock = resolveLogFilterBlock(filter.criteria.toBlock, latest, latest)
    const minedTo = toBlock.number < latest ? toBlock.number : latest
    const logs: unknown[] = []
    for (let number = filter.nextBlock; number <= minedTo; number++) {
      const block = this.chain.getBlockByNumber(number)
      if (block !== undefined) {
        logs.push(...collectMatchingLogs(block, filter.criteria).map((log) => formatQRLLog(log)))
      }
    }
    if (filter.nextBlock <= minedTo) {
      filter.nextBlock = minedTo + 1n
    }
    if (toBlock.includesPending && filter.nextBlock <= latest + 1n) {
      const pending = await this.chain.getPendingBlock()
      logs.push(...collectMatchingLogs(pending, filter.criteria).map((log) => formatQRLLog(log)))
    }
    return logs
  }

  private async getFilterLogs(params: unknown[]): Promise<unknown[]> {
    const filter = this.lookupFilter(params, 'qrl_getFilterLogs')
    if (filter.type !== 'log') {
      throw invalidParams('qrl_getFilterLogs is only supported for log filters')
    }
    // Full evaluation of the ORIGINAL criteria, range included.
    return this.getLogs([serializeLogCriteria(filter.criteria)])
  }

  private async uninstallFilter(params: unknown[]): Promise<boolean> {
    expectParamCount('qrl_uninstallFilter', params, 1)
    if (typeof params[0] !== 'string') {
      throw invalidParams('qrl_uninstallFilter filter id must be a string')
    }
    this.sweepExpiredFilters()
    const deleted = this.filters.delete(params[0])
    this.scheduleFilterSweep()
    return deleted
  }

  private async pendingTransactions(): Promise<unknown[]> {
    const pending = await this.chain.getPendingBlock()
    return pending.transactions.map((tx) => {
      const indexed = this.chain.getIndexedTransaction(tx.hash())
      const formatted = formatQRLTransaction(
        tx,
        undefined,
        undefined,
        indexed?.sender,
      ) as unknown as Record<string, unknown>
      formatted.blockHash = null
      formatted.blockNumber = null
      formatted.transactionIndex = null
      return formatted
    })
  }

  private async createTransaction(
    request: QRLProviderTransactionRequest,
    sender: qrl.QRLAddress,
    stateManager: stateQrl.QRLStateManager = this.chain.stateManager,
  ): Promise<txQrl.QRLDynamicFeeTransaction> {
    const chainId = this.defaultContext.chainId
    const nonce =
      request.nonce === undefined
        ? await stateManager.getNonce(sender)
        : parseQuantity(request.nonce, 'nonce')

    return new txQrl.QRLDynamicFeeTransaction({
      chainId,
      nonce,
      gasTipCap: parseOptionalQuantity(request.maxPriorityFeePerGas, 0n, 'maxPriorityFeePerGas'),
      gasFeeCap: parseOptionalQuantity(request.maxFeePerGas, 0n, 'maxFeePerGas'),
      gasLimit: parseGasLimit(request),
      to: request.to === undefined ? undefined : parseAddress(request.to),
      value: parseOptionalQuantity(request.value, 0n, 'value'),
      data: parseOptionalData(request.data),
    })
  }

  private resolveStateManager(value: unknown, allowPending: boolean): stateQrl.QRLStateManager {
    if (allowPending) {
      assertLatestOrPendingBlockTag(value)
      return value === 'pending' ? this.chain.getPendingStateManager() : this.chain.stateManager
    }
    assertLatestBlockTag(value)
    return this.chain.stateManager
  }

  private async resolveBlock(value: unknown) {
    if (value === 'latest') {
      return this.chain.getLatestBlock()
    }
    if (value === 'pending') {
      return this.chain.getPendingBlock()
    }
    if (value === 'earliest') {
      return this.chain.getBlockByNumber(0n)
    }
    return this.chain.getBlockByNumber(parseQuantity(value, 'block number'))
  }
}

// Polling filters expire after five minutes of inactivity (matching both
// the ETH baseline and go-qrl); every filter carries a deadline refreshed
// by the polling calls. Subscriptions never expire — their lifecycle is the
// transport connection.
export const QRL_FILTER_DEADLINE_MS = 5 * 60 * 1000

type QRLInstalledFilter = (
  | { type: 'log'; criteria: QRLLogFilter; minimumBlock: bigint; nextBlock: bigint }
  | { type: 'block'; lastBlock: bigint }
  | { type: 'pendingTx'; reported: Set<string> }
) & { deadline: number }

type QRLSubscription =
  | { type: 'newHeads' }
  | { type: 'newPendingTransactions'; fullObjects: boolean }
  | { type: 'logs'; criteria: QRLLogFilter; fromBound?: bigint; toBound?: bigint }

// Live log subscriptions follow go-qrl's range rules
// (qrl/filters/filter_system.go): the allowed combinations are
// (number, number) with from <= to, (number, latest), and
// (latest, latest); 'pending' and (latest, number) are invalid.
// 'earliest' is the number 0.
type QRLSubscriptionBound = { kind: 'latest' } | { kind: 'number'; value: bigint }

function parseSubscriptionBound(value: unknown, name: string): QRLSubscriptionBound {
  if (value === undefined || value === 'latest') {
    return { kind: 'latest' }
  }
  if (value === 'earliest') {
    return { kind: 'number', value: 0n }
  }
  if (value === 'pending') {
    throw invalidParams(`qrl_subscribe logs ${name} cannot be 'pending'`)
  }
  return { kind: 'number', value: parseQuantity(value, `qrl_subscribe logs ${name}`) }
}

function serializeLogCriteria(criteria: QRLLogFilter): Record<string, unknown> {
  return {
    fromBlock: criteria.fromBlock,
    toBlock: criteria.toBlock,
    address: criteria.addresses,
    topics: criteria.topics?.map((topic) => (topic === null ? null : Array.from(topic))),
  }
}

interface QRLLogFilter {
  fromBlock?: unknown
  toBlock?: unknown
  blockHash?: Uint8Array
  addresses?: string[]
  topics?: Array<Set<string> | null>
}

function parseLogFilter(value: unknown): QRLLogFilter {
  if (!isRecord(value)) {
    throw invalidParams('qrl_getLogs filter must be an object')
  }
  if (
    value.blockHash !== undefined &&
    (value.fromBlock !== undefined || value.toBlock !== undefined)
  ) {
    throw invalidParams('qrl_getLogs blockHash cannot be combined with fromBlock or toBlock')
  }

  return {
    fromBlock: value.fromBlock,
    toBlock: value.toBlock,
    blockHash: value.blockHash === undefined ? undefined : parseHash(value.blockHash),
    addresses: parseLogFilterAddresses(value.address),
    topics: parseLogFilterTopics(value.topics),
  }
}

// go-qrl criteria semantics (qrl/filters/api.go): an empty address list is
// a wildcard, at most four topic positions, at most 1000 alternatives per
// position, an empty alternative list is a wildcard for its position, and a
// null among alternatives makes the whole position a wildcard.
const MAX_LOG_TOPIC_POSITIONS = 4
const MAX_LOG_TOPIC_ALTERNATIVES = 1000

function parseLogFilterAddresses(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value === 'string' || value instanceof qrl.QRLAddress) {
    return [parseAddress(value).toString()]
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return undefined
    }
    return value.map((entry) => parseAddress(entry).toString())
  }
  throw invalidParams('qrl_getLogs address must be a QRL address or an array of QRL addresses')
}

function parseLogFilterTopics(value: unknown): Array<Set<string> | null> | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value)) {
    throw invalidParams('qrl_getLogs topics must be an array')
  }
  if (value.length > MAX_LOG_TOPIC_POSITIONS) {
    throw invalidParams(`qrl_getLogs allows at most ${MAX_LOG_TOPIC_POSITIONS} topic positions`)
  }
  return value.map((entry, index) => {
    if (entry === null || entry === undefined) {
      return null
    }
    if (typeof entry === 'string' || entry instanceof Uint8Array) {
      return new Set([bytesToHex(parseLogTopic(entry))])
    }
    if (Array.isArray(entry)) {
      if (entry.length > MAX_LOG_TOPIC_ALTERNATIVES) {
        throw invalidParams(
          `qrl_getLogs allows at most ${MAX_LOG_TOPIC_ALTERNATIVES} topic alternatives`,
        )
      }
      if (entry.length === 0 || entry.some((topic) => topic === null || topic === undefined)) {
        return null
      }
      return new Set(entry.map((topic) => bytesToHex(parseLogTopic(topic))))
    }
    throw invalidParams(`qrl_getLogs topic at index ${index} must be a topic or topic array`)
  })
}

function parseLogTopic(value: unknown): Uint8Array {
  return parseFixedBytes('QRL log topic', value, 64)
}

interface ResolvedLogFilterBlock {
  number: bigint
  includesPending: boolean
}

function resolveLogFilterBlock(
  value: unknown,
  fallback: bigint,
  latest: bigint,
): ResolvedLogFilterBlock {
  if (value === undefined) {
    return { number: fallback, includesPending: false }
  }
  if (value === 'latest') {
    return { number: latest, includesPending: false }
  }
  if (value === 'pending') {
    return { number: latest + 1n, includesPending: true }
  }
  if (value === 'earliest') {
    return { number: 0n, includesPending: false }
  }
  return { number: parseQuantity(value, 'log filter block'), includesPending: false }
}

function resolveInstalledFilterStart(value: unknown, latest: bigint): bigint {
  if (value === undefined || value === 'latest' || value === 'pending') {
    return latest + 1n
  }
  if (value === 'earliest') {
    return 0n
  }
  return parseQuantity(value, 'log filter block')
}

function resolveInstalledFilterMinimum(value: unknown): bigint {
  if (value === undefined || value === 'latest' || value === 'pending' || value === 'earliest') {
    return 0n
  }
  return parseQuantity(value, 'log filter block')
}

function maxBigInt(left: bigint, right: bigint): bigint {
  return left > right ? left : right
}

function collectMatchingLogs(block: blockQrl.QRLBlock, filter: QRLLogFilter): blockQrl.QRLLog[] {
  const logs: blockQrl.QRLLog[] = []
  for (const receipt of block.receipts) {
    for (const log of receipt.logs) {
      if (matchesLogFilter(log, filter)) {
        logs.push(log)
      }
    }
  }
  return logs
}

function matchesLogFilter(log: blockQrl.QRLLog, filter: QRLLogFilter): boolean {
  if (filter.addresses !== undefined && !filter.addresses.includes(log.address.toString())) {
    return false
  }
  if (filter.topics === undefined) {
    return true
  }

  const logTopics = log.topics.map((topic) => bytesToHex(topic))
  return filter.topics.every((acceptedTopics, index) => {
    if (acceptedTopics === null) {
      return true
    }
    const topic = logTopics[index]
    return topic !== undefined && acceptedTopics.has(topic)
  })
}

const RPC_TRANSACTION_QUANTITY_FIELDS = [
  'nonce',
  'gas',
  'gasLimit',
  'gasPrice',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
  'value',
  'chainId',
] as const

function parseTransactionRequest(value: unknown): QRLProviderTransactionRequest {
  if (!isRecord(value) || typeof value.from !== 'string') {
    throw invalidParams('QRL transaction request requires a from address')
  }
  for (const field of RPC_TRANSACTION_QUANTITY_FIELDS) {
    const quantity = value[field]
    if (quantity !== undefined && !isRpcQuantity(quantity)) {
      throw invalidParams(`QRL ${field} must be a canonical 0x quantity`)
    }
  }
  return value as unknown as QRLProviderTransactionRequest
}

function isRpcQuantity(value: unknown): value is string {
  return typeof value === 'string' && /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value)
}

function parseAddress(value: unknown): qrl.QRLAddress {
  if (value instanceof qrl.QRLAddress) {
    return qrl.QRLAddress.fromBytes(value.toBytes())
  }
  if (typeof value !== 'string') {
    throw invalidParams('QRL address must be a string')
  }
  try {
    return value.startsWith('0x') ? qrl.QRLAddress.fromHex(value) : qrl.QRLAddress.fromString(value)
  } catch (error) {
    throw invalidParams('Invalid QRL address', error)
  }
}

function parseHash(value: unknown): Uint8Array {
  return parseFixedBytes('QRL hash', value, 32)
}

function parseFixedBytes(name: string, value: unknown, length: number): Uint8Array {
  if (value instanceof Uint8Array) {
    if (value.length !== length) {
      throw invalidParams(`Invalid ${name} length=${value.length}`)
    }
    return new Uint8Array(value)
  }
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]*$/.test(value)) {
    throw invalidParams(`${name} must be 0x-prefixed hex`)
  }
  const bytes = hexToBytes(value as PrefixedHexString)
  if (bytes.length !== length) {
    throw invalidParams(`Invalid ${name} length=${bytes.length}`)
  }
  return bytes
}

function parseOptionalData(value: QRLProviderTransactionRequest['data']): Uint8Array {
  if (value === undefined) {
    return new Uint8Array(0)
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value)
  }
  if (typeof value !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(value)) {
    throw invalidParams('QRL data must be even-length 0x-prefixed hex')
  }
  return hexToBytes(value as PrefixedHexString)
}

function parseGasLimit(request: QRLProviderTransactionRequest): bigint {
  const gas = parseOptionalQuantity(request.gas, undefined, 'gas')
  const gasLimit = parseOptionalQuantity(request.gasLimit, undefined, 'gasLimit')
  if (gas !== undefined && gasLimit !== undefined && gas !== gasLimit) {
    throw invalidParams('QRL gas and gasLimit cannot differ')
  }
  return gas ?? gasLimit ?? DEFAULT_GAS_LIMIT
}

function parseOptionalGasLimit(request: QRLProviderTransactionRequest): bigint | undefined {
  const gas = parseOptionalQuantity(request.gas, undefined, 'gas')
  const gasLimit = parseOptionalQuantity(request.gasLimit, undefined, 'gasLimit')
  if (gas !== undefined && gasLimit !== undefined && gas !== gasLimit) {
    throw invalidParams('QRL gas and gasLimit cannot differ')
  }
  return gas ?? gasLimit
}

function parseOptionalQuantity(
  value: bigint | number | string | undefined,
  fallback: bigint | undefined,
  name: string,
): bigint
function parseOptionalQuantity(
  value: bigint | number | string | undefined,
  fallback: bigint,
  name: string,
): bigint
function parseOptionalQuantity(
  value: bigint | number | string | undefined,
  fallback: bigint | undefined,
  name: string,
): bigint | undefined {
  return value === undefined ? fallback : parseQuantity(value, name)
}

function parseQuantity(value: unknown, name: string): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) {
      throw invalidParams(`QRL ${name} cannot be negative`)
    }
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw invalidParams(`QRL ${name} must be a non-negative safe integer`)
    }
    return BigInt(value)
  }
  if (typeof value === 'string') {
    if (/^0x[0-9a-fA-F]+$/.test(value)) {
      return BigInt(value)
    }
    if (/^[0-9]+$/.test(value)) {
      return BigInt(value)
    }
  }
  throw invalidParams(`QRL ${name} must be a quantity`)
}

function optionalRecordQuantity(record: Record<string, unknown>, name: string): bigint | undefined {
  return record[name] === undefined ? undefined : parseQuantity(record[name], name)
}

function assertLatestBlockTag(value: unknown): void {
  if (value === undefined || value === 'latest') {
    return
  }
  throw invalidParams('Only latest block tag is supported for this QRL local provider method')
}

function assertLatestOrPendingBlockTag(value: unknown): void {
  if (value === undefined || value === 'latest' || value === 'pending') {
    return
  }
  throw invalidParams(
    'Only latest and pending block tags are supported for this QRL local provider method',
  )
}

function parseIncludeTransactions(value: unknown): boolean {
  if (value === undefined) {
    return false
  }
  if (typeof value !== 'boolean') {
    throw invalidParams('includeTransactions must be boolean')
  }
  return value
}

function expectParamCount(method: string, params: unknown[], count: number): void {
  if (params.length !== count) {
    throw invalidParams(`${method} expects ${count} params`)
  }
}

function expectParamRange(method: string, params: unknown[], min: number, max: number): void {
  if (params.length < min || params.length > max) {
    throw invalidParams(`${method} expects ${min}-${max} params`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidParams(message: string, data?: unknown): QRLProviderError {
  return new QRLProviderError(-32602, message, data)
}

interface TracedOutcome {
  gasUsed: bigint
  gasLimit: bigint
  returnValue: Uint8Array
  failed: boolean
  errorMessage?: string
}

function parseTraceConfig(raw: unknown): {
  disableStack?: boolean
  enableMemory?: boolean
  limit?: number
} {
  if (raw === undefined || raw === null) {
    return {}
  }
  if (!isRecord(raw)) {
    throw invalidParams('trace config must be an object')
  }
  if (raw.tracer !== undefined) {
    throw invalidParams('custom tracers are not supported on qrlLocal')
  }
  if (raw.disableStorage === false) {
    // go-qrl captures storage by default; qrlLocal does not implement
    // storage capture, so an EXPLICIT request for it must fail loudly
    // instead of returning a trace that silently lacks it.
    throw invalidParams('storage capture is not supported on qrlLocal')
  }
  const limit =
    raw.limit === undefined ? undefined : Number(parseQuantity(raw.limit, 'trace limit'))
  return {
    disableStack: raw.disableStack === true,
    enableMemory: raw.enableMemory === true,
    limit,
  }
}
