import { qrl as blockQrl } from '@theqrl/block'
import type { qrl as evmQrl } from '@theqrl/evm'
import type { qrl as stateQrl } from '@theqrl/statemanager'
import type { qrl as txQrl } from '@theqrl/tx'
import { bytesToBigInt, bytesToHex, equalsBytes, type qrl } from '@theqrl/util'

import { type QRLRunTxContext } from './context.ts'
import { qrlRunBlockError } from './errors.ts'
import { createQRLReceiptFromRunTxResult } from './receipt.ts'
import { runQRLTx } from './runTx.ts'

import type { QRLRunTxResult } from './result.ts'

/** What running a block asks of the blockchain the block is taken into. */
export interface QRLRunBlockBlockchain {
  /** Checks a header against its parent, which the blockchain finds. */
  validateHeader(header: blockQrl.QRLBlockHeader): Promise<void>
  /** The hashes of the blocks before a block with this header, by block number: for BLOCKHASH. */
  getAncestorHashes?(header: blockQrl.QRLBlockHeader): Promise<ReadonlyMap<bigint, Uint8Array>>
}

export interface QRLRunBlockOptions {
  block: blockQrl.QRLBlock
  /** The state the block is run on: that of its parent. */
  stateManager: stateQrl.QRLStateManager
  evm?: evmQrl.QRLEVM
  /** The chain the block is of. */
  chainId: bigint
  /**
   * The blockchain the block is taken into. The header of the block is
   * checked through it before anything else, as go-qrl does, and BLOCKHASH
   * answers with the hashes of the blocks it has before the block.
   */
  blockchain?: QRLRunBlockBlockchain
  /**
   * The header of the parent of the block, where there is no blockchain to
   * find it: the header of the block is checked against it.
   */
  parent?: blockQrl.QRLBlockHeader
  /**
   * The senders of the transactions of the block, in their order. Given,
   * the signatures of the transactions are not looked at. Without them the
   * sender of each transaction is derived from its signature as go-qrl
   * does, and a block with a transaction that has none of its own is refused.
   */
  senders?: readonly qrl.QRLAddress[]
  /** Derives the senders in place of the signer of go-qrl for the chain. */
  signer?: txQrl.QRLSigner
  /**
   * The hashes BLOCKHASH can answer with, by block number, beside those of
   * the blockchain. That of the parent is taken from the header of the block.
   */
  blockHashes?: ReadonlyMap<bigint, Uint8Array>
  /** Leaves out the checks of the header against its parent and of the body against the header. */
  skipBlockValidation?: boolean
  /**
   * Leaves out the check of the header against its parent: for a block whose
   * header is known to be good, or that is run where its parent is not known.
   */
  skipHeaderValidation?: boolean
  /**
   * Leaves out the checks of what the header says of the result: the gas
   * used, the bloom, the receipts root and the state root. For a block that is
   * being built, whose header is to be made from the result.
   */
  generate?: boolean
}

export interface QRLRunBlockResult {
  /** The results of the transactions, in their order. */
  results: QRLRunTxResult[]
  receipts: blockQrl.QRLReceipt[]
  gasUsed: bigint
  logsBloom: Uint8Array
  receiptsRoot: Uint8Array
  /** The root of the state after the block. */
  stateRoot: Uint8Array
}

/**
 * Runs a block on the state of its parent as go-qrl does: it checks the header
 * against its parent and the body against the header, applies the
 * transactions in their order, each held to the gas the block has left, pays
 * the withdrawals, and checks the result against the header: the gas used,
 * the bloom, the receipts root and the state root, in that order.
 *
 * The parent is found by the blockchain, or is given. With neither the header
 * cannot be checked, and the block is refused unless that check is left out.
 *
 * A block that is refused leaves the state as it was.
 */
export async function runQRLBlock(options: QRLRunBlockOptions): Promise<QRLRunBlockResult> {
  const { block, stateManager } = options
  const { header } = block

  if (options.skipBlockValidation !== true) {
    if (options.skipHeaderValidation !== true) {
      if (options.blockchain !== undefined) {
        await options.blockchain.validateHeader(header)
      } else if (options.parent !== undefined) {
        header.validate(options.parent)
      } else {
        throw qrlRunBlockError(
          'CANNOT_VALIDATE_HEADER',
          'QRL block header cannot be checked: there is neither a blockchain nor the header of its parent',
        )
      }
    }
    await block.validateData()
  }
  if (options.senders !== undefined && options.senders.length !== block.transactions.length) {
    throw qrlRunBlockError(
      'SENDERS_MISMATCH',
      'QRL block is not given one sender for each of its transactions',
    )
  }

  const context: QRLRunTxContext = {
    chainId: options.chainId,
    baseFee: header.baseFee,
    coinbase: header.coinbase,
    blockNumber: header.number,
    timestamp: header.timestamp,
    gasLimit: header.gasLimit,
    noBaseFee: false,
    prevRandao: bytesToBigInt(header.random),
    blockHashes: await blockHashesOf(header, options),
  }
  const blockHash = block.hash()

  await stateManager.checkpoint()
  try {
    const results: QRLRunTxResult[] = []
    const receipts: blockQrl.QRLReceipt[] = []
    let gasUsed = 0n
    let logIndex = 0

    for (const [index, tx] of block.transactions.entries()) {
      let result: QRLRunTxResult
      try {
        result = await runQRLTx({
          tx,
          stateManager,
          evm: options.evm,
          sender: options.senders?.[index],
          signer: options.signer,
          context,
          blockGasUsed: gasUsed,
        })
      } catch (error) {
        throw qrlRunBlockError(
          'INVALID_TRANSACTION',
          `QRL block transaction ${index} [${bytesToHex(tx.hash())}] could not be applied: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { txIndex: index, cause: error },
        )
      }
      gasUsed += result.gasUsed

      const receipt = createQRLReceiptFromRunTxResult({
        result,
        cumulativeGasUsed: gasUsed,
      }).withInclusion({
        blockHash,
        blockNumber: header.number,
        transactionIndex: index,
        logIndexStart: logIndex,
      })
      logIndex += receipt.logs.length
      results.push(result)
      receipts.push(receipt)
    }

    // The withdrawals of the block are paid after its transactions. One of
    // nothing touches its account as a transfer of nothing does.
    for (const withdrawal of block.withdrawals) {
      await stateManager.addBalance(withdrawal.address, withdrawal.value())
    }
    await stateManager.cleanupTouchedAccounts()

    const logsBloom = blockQrl.createQRLReceiptsBloom(receipts)
    const receiptsRoot = await blockQrl.genQRLReceiptsRoot(receipts)
    if (options.generate !== true) {
      if (gasUsed !== header.gasUsed) {
        throw qrlRunBlockError(
          'INVALID_GAS_USED',
          `QRL block used ${gasUsed} gas, its header has ${header.gasUsed}`,
        )
      }
      if (!equalsBytes(logsBloom, header.logsBloom)) {
        throw qrlRunBlockError(
          'INVALID_BLOOM',
          'QRL block logs do not have the bloom in its header',
        )
      }
      if (!equalsBytes(receiptsRoot, header.receiptsRoot)) {
        throw qrlRunBlockError(
          'INVALID_RECEIPTS_ROOT',
          'QRL block receipts do not have the root in its header',
        )
      }
    }
    const stateRoot = await stateManager.getStateRoot()
    if (options.generate !== true && !equalsBytes(stateRoot, header.stateRoot)) {
      throw qrlRunBlockError(
        'INVALID_STATE_ROOT',
        'QRL block does not leave the state with the root in its header',
      )
    }

    await stateManager.commit()
    return { results, receipts, gasUsed, logsBloom, receiptsRoot, stateRoot }
  } catch (error) {
    await stateManager.revert()
    throw error
  }
}

// go-qrl answers BLOCKHASH with the hashes of the blocks before the block:
// for its parent from the header of the block, and for the ones before from
// its chain.
async function blockHashesOf(
  header: blockQrl.QRLBlockHeader,
  options: QRLRunBlockOptions,
): Promise<ReadonlyMap<bigint, Uint8Array>> {
  const hashes = new Map(await options.blockchain?.getAncestorHashes?.(header))
  for (const [number, hash] of options.blockHashes ?? []) {
    hashes.set(number, hash)
  }
  if (header.number > 0n) {
    hashes.set(header.number - 1n, header.parentHash)
  }
  return hashes
}
