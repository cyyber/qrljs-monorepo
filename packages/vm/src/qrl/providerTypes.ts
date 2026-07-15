import type { qrl as blockQrl } from '@theqrl/block'
import type { qrl as txQrl } from '@theqrl/tx'
import type { qrl } from '@theqrl/util'

import type { QRLRunTxContext } from './context.ts'
import type { QRLLocalChain } from './localChain.ts'

export interface QRLLocalProviderRequest {
  method: string
  params?: unknown[]
}

export interface QRLLocalProviderOptions {
  chain?: QRLLocalChain
  accounts?: QRLProviderAccount[]
  defaultContext?: QRLRunTxContext
  automine?: boolean
  /**
   * Genesis block timestamp in seconds. Later blocks default to
   * `parent + 1`, shifted by `qrl_increaseTime` /
   * `qrl_setNextBlockTimestamp`. Ignored when a prebuilt `chain` is
   * supplied.
   */
  initialTimestamp?: bigint
  /**
   * Throw from `qrl_sendTransaction` when an automined transaction reverts
   * (default `true`, matching the upstream in-memory network). The
   * transaction is still mined; the error carries the revert data and the
   * transaction hash.
   */
  throwOnTransactionFailures?: boolean
  /**
   * Throw from `qrl_call` when execution reverts (default `true`). When
   * disabled the raw return data of the revert is returned instead.
   */
  throwOnCallFailures?: boolean
  /**
   * Skip the deployed-code size limit (`QRL_MAX_CODE_SIZE`), e.g. for
   * coverage-instrumented contracts. Local testing only. Ignored when a
   * prebuilt `chain` is supplied.
   */
  allowUnlimitedContractSize?: boolean
  /**
   * Verifier/sender-deriver for `qrl_sendRawTransaction`. The local network
   * carries no cryptography of its own, so raw (ML-DSA-87 signed)
   * transactions are only accepted when a signer is injected; without one
   * the method fails with a clear error.
   */
  rawTransactionSigner?: txQrl.QRLSigner
  /**
   * Receives the raw calldata of every contract console log call executed on
   * the default chain. Ignored when a prebuilt `chain` is supplied (attach
   * the listener to that chain instead).
   */
  onConsoleLog?: (input: Uint8Array) => void
  /**
   * Receives every `qrl_subscribe` push notification as
   * `{ subscription, result }`. The transport layer (e.g. the Hardhat
   * WebSocket server) maps subscription ids to client connections. Without
   * this listener `qrl_subscribe` is rejected — subscriptions require a
   * transport with push support.
   */
  onSubscriptionEvent?: (event: { subscription: string; result: unknown }) => void
  /**
   * Millisecond clock driving polling-filter inactivity expiry (five
   * minutes, as in go-qrl). Defaults to `Date.now`; injectable so tests can
   * advance time instantly. Subscriptions never expire.
   */
  filterNow?: () => number
}

export interface QRLProviderAccount {
  address: qrl.QRLAddress
  balance?: bigint
  nonce?: bigint
  signer?: txQrl.QRLSigner
}

export interface QRLProviderTransactionRequest {
  from: string
  to?: string
  nonce?: bigint | number | string
  gas?: bigint | number | string
  gasLimit?: bigint | number | string
  maxFeePerGas?: bigint | number | string
  maxPriorityFeePerGas?: bigint | number | string
  value?: bigint | number | string
  data?: string | Uint8Array
}

export type QRLBlockTag = 'latest' | 'earliest'

export interface QRLFormattedTransaction {
  hash: string
  type: string
  chainId: string
  nonce: string
  from?: string
  to?: string
  gas: string
  gasLimit: string
  gasFeeCap: string
  gasTipCap: string
  maxFeePerGas: string
  maxPriorityFeePerGas: string
  value: string
  input: string
  data: string
  blockHash?: string
  blockNumber?: string
  transactionIndex?: string
}

export interface QRLFormattedBlock {
  hash: string
  parentHash: string
  number: string
  timestamp: string
  gasLimit: string
  gasUsed: string
  baseFeePerGas: string
  miner: string
  stateRoot: string
  transactionsRoot: string
  receiptsRoot: string
  logsBloom: string
  transactions: string[] | QRLFormattedTransaction[]
  receipts: ReturnType<blockQrl.QRLReceipt['toJSON']>[]
}
