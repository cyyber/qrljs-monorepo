import type { qrl } from '@theqrl/util'

export interface QRLRunTxContext {
  chainId: bigint
  baseFee?: bigint
  coinbase?: qrl.QRLAddress
  blockNumber?: bigint
  timestamp?: bigint
  gasLimit?: bigint
  noBaseFee?: boolean
  /** What PREVRANDAO pushes: the `random` of the block header. */
  prevRandao?: bigint
  /** The hashes BLOCKHASH can answer with, by block number. */
  blockHashes?: ReadonlyMap<bigint, Uint8Array>
}

export interface NormalizedQRLRunTxContext {
  chainId: bigint
  baseFee: bigint
  coinbase: qrl.QRLAddress
  blockNumber: bigint
  timestamp: bigint
  gasLimit: bigint
  noBaseFee: boolean
  prevRandao?: bigint
  blockHashes?: ReadonlyMap<bigint, Uint8Array>
}
