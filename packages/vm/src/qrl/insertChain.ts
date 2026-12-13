import { qrl as blockQrl } from '@theqrl/block'
import type { qrl as evmQrl } from '@theqrl/evm'
import type { qrl as stateQrl } from '@theqrl/statemanager'
import type { qrl as txQrl } from '@theqrl/tx'
import { bytesToHex, equalsBytes, type qrl } from '@theqrl/util'

import { qrlRunBlockError } from './errors.ts'
import { type QRLRunBlockBlockchain, type QRLRunBlockResult, runQRLBlock } from './runBlock.ts'

/** What taking blocks into a chain asks of its blockchain. */
export interface QRLInsertChainBlockchain extends QRLRunBlockBlockchain {
  hasBlock(hash: Uint8Array): Promise<boolean>
  getBlock(blockId: Uint8Array | bigint | number): Promise<blockQrl.QRLBlock>
  getCanonicalHeadHeader(): Promise<blockQrl.QRLBlockHeader>
  putBlock(block: blockQrl.QRLBlock, options?: { setHead?: boolean }): Promise<void>
  setCanonicalHead(hash: Uint8Array): Promise<void>
  resetCanonicalHead(number: bigint): Promise<void>
}

export interface QRLChainOptions {
  blockchain: QRLInsertChainBlockchain
  /** The state of the head of the chain, which keeps the states of the blocks before. */
  stateManager: stateQrl.QRLStateManager
}

export interface QRLInsertChainOptions extends QRLChainOptions {
  /** The blocks to take, each the child of the one before it. */
  blocks: readonly blockQrl.QRLBlock[]
  evm?: evmQrl.QRLEVM
  /** The chain the blocks are of. */
  chainId: bigint
  /**
   * The senders of the transactions of each block, in the order of the
   * blocks. Without them the sender of each transaction is derived from
   * its signature, as go-qrl does.
   */
  senders?: readonly (readonly qrl.QRLAddress[])[]
  /** Derives the senders in place of the signer of go-qrl for the chain. */
  signer?: txQrl.QRLSigner
  /**
   * Whether a block that is taken becomes the head of the chain. It does,
   * unless this is false: go-qrl then keeps the block for its consensus
   * client to choose it, or not.
   */
  setHead?: boolean
}

/**
 * Takes blocks into a chain as go-qrl does, one after the other: the header
 * of a block is checked against its parent and its body against its header,
 * the block is run on the state of its parent, and the result is checked
 * against the header. Only then does the blockchain have the block, which
 * becomes its head.
 *
 * A block the chain has, with its state, is not run again. The blocks before
 * one that is refused stay in the chain. After it, the state is that of the
 * head of the chain.
 *
 * Gives the result of each block, and none for a block that was not run.
 */
export async function insertQRLChain(
  options: QRLInsertChainOptions,
): Promise<(QRLRunBlockResult | undefined)[]> {
  const { blocks, blockchain, stateManager } = options
  for (let i = 1; i < blocks.length; i++) {
    const { header } = blocks[i]
    const previous = blocks[i - 1]
    if (
      header.number !== previous.header.number + 1n ||
      !equalsBytes(header.parentHash, previous.hash())
    ) {
      throw qrlRunBlockError(
        'NON_CONTIGUOUS_INSERT',
        `QRL blocks are not a chain: block ${i} does not come after block ${i - 1}`,
      )
    }
  }
  if (options.senders !== undefined && options.senders.length !== blocks.length) {
    throw qrlRunBlockError(
      'SENDERS_MISMATCH',
      'QRL blocks are not given the senders of each of them',
    )
  }

  const results: (QRLRunBlockResult | undefined)[] = []
  const state = new ChainState(stateManager)
  try {
    for (const [index, block] of blocks.entries()) {
      const { header } = block
      const hash = block.hash()
      await blockchain.validateHeader(header)
      if (block.size() > blockQrl.QRL_MAX_BLOCK_SIZE) {
        throw blockQrl.qrlBlockValidationError(
          'BLOCK_OVERSIZED',
          'QRL block is above the largest size',
        )
      }
      const stored = await blockchain.hasBlock(hash)
      if (stored && (await stateManager.hasStateRoot(header.stateRoot))) {
        // The chain has the block and its state: the blockchain leaves it
        // where it is, or makes it the head.
        await blockchain.putBlock(block, { setHead: options.setHead })
        results.push(undefined)
        continue
      }
      await block.validateData()

      const parent = await blockchain.getBlock(header.parentHash)
      await state.goTo(parent.header.stateRoot)
      const result = await runQRLBlock({
        block,
        stateManager,
        evm: options.evm,
        chainId: options.chainId,
        senders: options.senders?.[index],
        signer: options.signer,
        blockchain,
        skipBlockValidation: true,
      })
      state.isAt(result.stateRoot)

      if (!stored) {
        await blockchain.putBlock(block, { setHead: options.setHead })
      } else if (options.setHead !== false) {
        // A block whose state was not kept is run again, and is the head then.
        await blockchain.setCanonicalHead(hash)
      }
      results.push(result)
    }
  } finally {
    await state.goToHeadOf(blockchain)
  }
  return results
}

/**
 * Makes a block the chain has the head of its canonical chain, as go-qrl
 * does for the block its consensus client has chosen. The state is then
 * that of the block, which has to be kept: the block is not run again.
 */
export async function setQRLCanonicalHead(
  options: QRLChainOptions & { hash: Uint8Array },
): Promise<void> {
  const { blockchain } = options
  const state = new ChainState(options.stateManager)
  const block = await blockchain.getBlock(options.hash)
  if (!(await state.has(block.header.stateRoot))) {
    throw qrlRunBlockError('PRUNED_ANCESTOR', 'QRL state of the block is not kept')
  }
  await blockchain.setCanonicalHead(options.hash)
  await state.goTo(block.header.stateRoot)
}

/**
 * Goes back to the block of the canonical chain with a number, as go-qrl
 * does when its head is set back, and further back if the state of that
 * block is not kept. The blocks after the new head are dropped, and the
 * state is that of the new head, if it is kept.
 */
export async function resetQRLCanonicalHead(
  options: QRLChainOptions & { number: bigint },
): Promise<void> {
  const { blockchain } = options
  const state = new ChainState(options.stateManager)
  await blockchain.resetCanonicalHead(options.number)
  let head = await blockchain.getCanonicalHeadHeader()
  while (!(await state.has(head.stateRoot)) && (await blockchain.hasBlock(head.parentHash))) {
    await blockchain.resetCanonicalHead(head.number - 1n)
    head = await blockchain.getCanonicalHeadHeader()
  }
  await state.goToHeadOf(blockchain)
}

// Keeps track of the state the state manager is in, so that it is not set
// again to the state it has.
class ChainState {
  private readonly stateManager: stateQrl.QRLStateManager
  private root?: string
  private rootTaken = false

  public constructor(stateManager: stateQrl.QRLStateManager) {
    this.stateManager = stateManager
  }

  public isAt(root: Uint8Array): void {
    this.root = bytesToHex(root)
  }

  /** Goes to the state a block is run on: go-qrl refuses the block if it does not have it. */
  public async goTo(root: Uint8Array): Promise<void> {
    if (this.root === bytesToHex(root)) {
      return
    }
    if (!(await this.has(root))) {
      throw qrlRunBlockError('PRUNED_ANCESTOR', 'QRL state of the parent of the block is not kept')
    }
    await this.stateManager.setStateRoot(root)
    this.isAt(root)
  }

  public async goToHeadOf(blockchain: QRLInsertChainBlockchain): Promise<void> {
    const { stateRoot } = await blockchain.getCanonicalHeadHeader()
    if (this.root !== bytesToHex(stateRoot) && (await this.has(stateRoot))) {
      await this.stateManager.setStateRoot(stateRoot)
      this.isAt(stateRoot)
    }
  }

  /** Whether the state of a root is kept, or is the state the state manager is in. */
  public async has(root: Uint8Array): Promise<boolean> {
    if (await this.stateManager.hasStateRoot(root)) {
      return true
    }
    if (this.rootTaken) {
      return false
    }
    // The state manager may be in that state, with no root taken of it yet:
    // as when it was given the accounts of the genesis.
    this.rootTaken = true
    await this.stateManager.getStateRoot()
    return this.stateManager.hasStateRoot(root)
  }
}
