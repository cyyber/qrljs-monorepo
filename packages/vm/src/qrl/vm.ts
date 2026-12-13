import { qrl as evmQrl } from '@theqrl/evm'
import { qrl as stateQrl } from '@theqrl/statemanager'

import { type QRLRunTxContext } from './context.ts'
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
}
