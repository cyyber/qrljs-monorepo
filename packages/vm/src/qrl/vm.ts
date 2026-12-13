import { qrl as evmQrl } from '@theqrl/evm'
import { qrl as stateQrl } from '@theqrl/statemanager'

import { type QRLRunTxContext } from './context.ts'
import { qrlRunBlockError } from './errors.ts'
import {
  type QRLInsertChainBlockchain,
  type QRLInsertChainOptions,
  insertQRLChain,
  resetQRLCanonicalHead,
  setQRLCanonicalHead,
} from './insertChain.ts'
import { type QRLRunBlockBlockchain, type QRLRunBlockOptions, runQRLBlock } from './runBlock.ts'
import { type QRLRunTxOptions, runQRLTx } from './runTx.ts'

export interface QRLVMOptions {
  stateManager?: stateQrl.QRLStateManager
  evm?: evmQrl.QRLEVM
  context?: QRLRunTxContext
  /** The blockchain the blocks the VM runs are taken into. */
  blockchain?: QRLRunBlockBlockchain
}

export class QRLVM {
  public readonly stateManager: stateQrl.QRLStateManager
  public readonly evm: evmQrl.QRLEVM
  public readonly blockchain?: QRLRunBlockBlockchain
  private readonly context?: QRLRunTxContext

  public constructor(options: QRLVMOptions = {}) {
    this.stateManager = options.stateManager ?? new stateQrl.QRLStateManager()
    this.evm = options.evm ?? new evmQrl.QRLEVM({ stateManager: this.stateManager })
    this.context = options.context
    this.blockchain = options.blockchain
  }

  public runTx(
    options: Omit<QRLRunTxOptions, 'stateManager' | 'evm'>,
  ): ReturnType<typeof runQRLTx> {
    return runQRLTx({
      ...options,
      stateManager: this.stateManager,
      evm: this.evm,
      context: options.context ?? this.context,
    })
  }

  /**
   * Runs a block on the state of the VM. Its chain is that of the context of
   * the VM, and its header is checked through the blockchain of the VM, if
   * none is given.
   */
  public runBlock(
    options: Omit<QRLRunBlockOptions, 'stateManager' | 'evm' | 'chainId'> & { chainId?: bigint },
  ): ReturnType<typeof runQRLBlock> {
    return runQRLBlock({
      ...options,
      blockchain: options.blockchain ?? this.blockchain,
      chainId: options.chainId ?? this.context?.chainId ?? 1n,
      stateManager: this.stateManager,
      evm: this.evm,
    })
  }
  /**
   * Takes blocks into the blockchain of the VM as go-qrl does: each is
   * checked, run on the state of its parent, and only then becomes the head
   * of the chain. After it, the state of the VM is that of the head.
   */
  public insertChain(
    blocks: QRLInsertChainOptions['blocks'],
    options: Pick<QRLInsertChainOptions, 'senders' | 'signer' | 'setHead'> & {
      chainId?: bigint
    } = {},
  ): ReturnType<typeof insertQRLChain> {
    return insertQRLChain({
      ...options,
      blocks,
      blockchain: this.chain(),
      chainId: options.chainId ?? this.context?.chainId ?? 1n,
      stateManager: this.stateManager,
      evm: this.evm,
    })
  }

  /** Makes a block of the blockchain of the VM its head, and the state of the VM that of the block. */
  public setCanonicalHead(hash: Uint8Array): Promise<void> {
    return setQRLCanonicalHead({ hash, blockchain: this.chain(), stateManager: this.stateManager })
  }

  /** Goes back to the block of the canonical chain with a number, and to its state. */
  public resetCanonicalHead(number: bigint): Promise<void> {
    return resetQRLCanonicalHead({
      number,
      blockchain: this.chain(),
      stateManager: this.stateManager,
    })
  }

  // The blockchain of the VM, if it is one that blocks can be taken into.
  private chain(): QRLInsertChainBlockchain {
    const blockchain = this.blockchain as Partial<QRLInsertChainBlockchain> | undefined
    if (
      typeof blockchain?.putBlock !== 'function' ||
      typeof blockchain.getBlock !== 'function' ||
      typeof blockchain.hasBlock !== 'function' ||
      typeof blockchain.getCanonicalHeadHeader !== 'function' ||
      typeof blockchain.setCanonicalHead !== 'function' ||
      typeof blockchain.resetCanonicalHead !== 'function'
    ) {
      throw qrlRunBlockError(
        'NO_BLOCKCHAIN',
        'QRL VM has no blockchain that blocks can be taken into',
      )
    }
    return blockchain as QRLInsertChainBlockchain
  }
}
