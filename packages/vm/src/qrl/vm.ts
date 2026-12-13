import { qrl as qrvmQrl } from '@theqrl/qrvm'
import { qrl as stateQrl } from '@theqrl/statemanager'

import { type RunTxContext } from './context.ts'
import { runBlockError } from './errors.ts'
import {
  type InsertChainBlockchain,
  type InsertChainOptions,
  insertChain,
  resetCanonicalHead,
  setCanonicalHead,
} from './insertChain.ts'
import { type RunBlockBlockchain, type RunBlockOptions, runBlock } from './runBlock.ts'
import { type RunTxOptions, runTx } from './runTx.ts'

export interface VMOptions {
  stateManager?: stateQrl.StateManager
  qrvm?: qrvmQrl.QRVM
  context?: RunTxContext
  /** The blockchain the blocks the VM runs are taken into. */
  blockchain?: RunBlockBlockchain
}

export class VM {
  public readonly stateManager: stateQrl.StateManager
  public readonly qrvm: qrvmQrl.QRVM
  public readonly blockchain?: RunBlockBlockchain
  private readonly context?: RunTxContext

  public constructor(options: VMOptions = {}) {
    this.stateManager = options.stateManager ?? new stateQrl.StateManager()
    this.qrvm = options.qrvm ?? new qrvmQrl.QRVM({ stateManager: this.stateManager })
    this.context = options.context
    this.blockchain = options.blockchain
  }

  public runTx(options: Omit<RunTxOptions, 'stateManager' | 'qrvm'>): ReturnType<typeof runTx> {
    return runTx({
      ...options,
      stateManager: this.stateManager,
      qrvm: this.qrvm,
      context: options.context ?? this.context,
    })
  }

  /**
   * Runs a block on the state of the VM. Its chain is that of the context of
   * the VM, and its header is checked through the blockchain of the VM, if
   * none is given.
   */
  public runBlock(
    options: Omit<RunBlockOptions, 'stateManager' | 'qrvm' | 'chainId'> & { chainId?: bigint },
  ): ReturnType<typeof runBlock> {
    return runBlock({
      ...options,
      blockchain: options.blockchain ?? this.blockchain,
      chainId: options.chainId ?? this.context?.chainId ?? 1n,
      stateManager: this.stateManager,
      qrvm: this.qrvm,
    })
  }
  /**
   * Takes blocks into the blockchain of the VM as go-qrl does: each is
   * checked, run on the state of its parent, and only then becomes the head
   * of the chain. After it, the state of the VM is that of the head.
   */
  public insertChain(
    blocks: InsertChainOptions['blocks'],
    options: Pick<InsertChainOptions, 'senders' | 'signer' | 'setHead'> & {
      chainId?: bigint
    } = {},
  ): ReturnType<typeof insertChain> {
    return insertChain({
      ...options,
      blocks,
      blockchain: this.chain(),
      chainId: options.chainId ?? this.context?.chainId ?? 1n,
      stateManager: this.stateManager,
      qrvm: this.qrvm,
    })
  }

  /** Makes a block of the blockchain of the VM its head, and the state of the VM that of the block. */
  public setCanonicalHead(hash: Uint8Array): Promise<void> {
    return setCanonicalHead({ hash, blockchain: this.chain(), stateManager: this.stateManager })
  }

  /** Goes back to the block of the canonical chain with a number, and to its state. */
  public resetCanonicalHead(number: bigint): Promise<void> {
    return resetCanonicalHead({
      number,
      blockchain: this.chain(),
      stateManager: this.stateManager,
    })
  }

  // The blockchain of the VM, if it is one that blocks can be taken into.
  private chain(): InsertChainBlockchain {
    const blockchain = this.blockchain as Partial<InsertChainBlockchain> | undefined
    if (
      typeof blockchain?.putBlock !== 'function' ||
      typeof blockchain.getBlock !== 'function' ||
      typeof blockchain.hasBlock !== 'function' ||
      typeof blockchain.getCanonicalHeadHeader !== 'function' ||
      typeof blockchain.setCanonicalHead !== 'function' ||
      typeof blockchain.resetCanonicalHead !== 'function'
    ) {
      throw runBlockError('NO_BLOCKCHAIN', 'QRL VM has no blockchain that blocks can be taken into')
    }
    return blockchain as InsertChainBlockchain
  }
}
