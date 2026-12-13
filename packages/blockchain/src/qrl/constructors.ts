import { Blockchain } from './blockchain.ts'
import { type GenesisData, createGenesisBlock, genGenesisStateRoot } from './genesis.ts'

import type { qrl as blockQrl } from '@theqrl/block'

export interface CreateBlockchainOptions {
  /** The genesis block of the chain. Given, the genesis and its state root are not looked at. */
  genesisBlock?: blockQrl.Block
  /** What the genesis block is made from. Without it, the block is that of an empty genesis. */
  genesis?: GenesisData
  /** The root of the state of the genesis, if it is known: it is not derived from the accounts then. */
  genesisStateRoot?: Uint8Array
  /** Whether a block is checked by the rules of go-qrl when it is put. It is, unless this is false. */
  validateBlocks?: boolean
}

/** Makes a blockchain that starts with the genesis block go-qrl makes from the genesis given. */
export async function createBlockchain(options: CreateBlockchainOptions = {}): Promise<Blockchain> {
  const genesis = options.genesis ?? {}
  const genesisBlock =
    options.genesisBlock ??
    createGenesisBlock(
      genesis,
      options.genesisStateRoot ?? (await genGenesisStateRoot(genesis.alloc)),
    )
  return new Blockchain({ genesisBlock, validateBlocks: options.validateBlocks })
}
