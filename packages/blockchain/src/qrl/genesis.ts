import { qrl as blockQrl } from '@theqrl/block'
import { qrl as stateQrl } from '@theqrl/statemanager'

import type { qrl } from '@theqrl/util'

/** The gas limit of a genesis block that is given none. */
export const QRL_GENESIS_GAS_LIMIT = 4_712_388n

/**
 * What the genesis block of a chain is made from, as the genesis of go-qrl:
 * the accounts the chain starts with, and the fields of the header that are
 * not taken from them.
 */
export interface QRLGenesisData {
  /** The accounts the chain starts with. */
  alloc?: stateQrl.QRLGenesisState
  timestamp?: bigint
  extraData?: Uint8Array
  /** The gas limit of the block: that of go-qrl for a genesis, if none or nothing is given. */
  gasLimit?: bigint
  /** The base fee of the block: the initial base fee, if none is given. */
  baseFee?: bigint
  coinbase?: qrl.QRLAddress
  /** The random value of the header: the mix hash of the genesis of go-qrl. */
  random?: Uint8Array
  // go-qrl has these three for tests of the consensus rules only.
  number?: bigint
  gasUsed?: bigint
  parentHash?: Uint8Array
}

/** The root of the state a chain starts with: that of the accounts of its genesis. */
export async function genQRLGenesisStateRoot(
  alloc: stateQrl.QRLGenesisState = {},
): Promise<Uint8Array> {
  const stateManager = new stateQrl.QRLStateManager()
  await stateManager.applyGenesisState(alloc)
  return stateManager.getStateRoot()
}

/**
 * The genesis block go-qrl makes from a genesis, given the root of the state
 * of its accounts: a block without transactions and withdrawals.
 */
export function createQRLGenesisBlock(
  genesis: QRLGenesisData,
  stateRoot: Uint8Array,
): blockQrl.QRLBlock {
  return new blockQrl.QRLBlock({
    header: {
      parentHash: genesis.parentHash,
      number: genesis.number,
      timestamp: genesis.timestamp,
      extraData: genesis.extraData,
      gasLimit:
        genesis.gasLimit === undefined || genesis.gasLimit === 0n
          ? QRL_GENESIS_GAS_LIMIT
          : genesis.gasLimit,
      gasUsed: genesis.gasUsed,
      baseFee: genesis.baseFee ?? blockQrl.QRL_INITIAL_BASE_FEE,
      coinbase: genesis.coinbase,
      random: genesis.random,
      stateRoot,
    },
  })
}
