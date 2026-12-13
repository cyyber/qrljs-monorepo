import { QRLBlockchain } from './blockchain.ts'
import { type QRLGenesisData, createQRLGenesisBlock, genQRLGenesisStateRoot } from './genesis.ts'

import type { qrl as blockQrl } from '@theqrl/block'

export interface QRLCreateBlockchainOptions {
  /** The genesis block of the chain. Given, the genesis and its state root are not looked at. */
  genesisBlock?: blockQrl.QRLBlock
  /** What the genesis block is made from. Without it, the block is that of an empty genesis. */
  genesis?: QRLGenesisData
  /** The root of the state of the genesis, if it is known: it is not derived from the accounts then. */
  genesisStateRoot?: Uint8Array
  /** Whether a block is checked by the rules of go-qrl when it is put. It is, unless this is false. */
  validateBlocks?: boolean
}

/** Makes a blockchain that starts with the genesis block go-qrl makes from the genesis given. */
export async function createQRLBlockchain(
  options: QRLCreateBlockchainOptions = {},
): Promise<QRLBlockchain> {
  const genesis = options.genesis ?? {}
  const genesisBlock =
    options.genesisBlock ??
    createQRLGenesisBlock(
      genesis,
      options.genesisStateRoot ?? (await genQRLGenesisStateRoot(genesis.alloc)),
    )
  return new QRLBlockchain({ genesisBlock, validateBlocks: options.validateBlocks })
}
