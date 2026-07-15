export * from './address.ts'
export * from './context.ts'
export * from './errors.ts'
export * from './localChain.ts'
export * from './result.ts'
export * from './provider.ts'
export * from './providerFormat.ts'
export * from './providerTypes.ts'
export * from './receipt.ts'
export * from './opcodeNames.ts'
export * from './runTx.ts'
export * from './tracer.ts'
export * from './snapshot.ts'
export * from './vm.ts'

/**
 * Capability flag for downstream feature detection: builds exporting `true`
 * support the contract console logging listener plumbing
 * (`QRLLocalProviderOptions.onConsoleLog`, `QRLLocalChain.consoleLogEmitter`).
 */
export const QRL_CONSOLE_LOG_SUPPORTED = true

/**
 * Capability flag for downstream feature detection: builds exporting `true`
 * support local time manipulation (`qrl_increaseTime`,
 * `qrl_setNextBlockTimestamp`, `QRLLocalProviderOptions.initialTimestamp`).
 */
export const QRL_TIME_CONTROLS_SUPPORTED = true

/**
 * Capability flag for downstream feature detection: builds exporting `true`
 * support the transaction/call failure flags
 * (`QRLLocalProviderOptions.throwOnTransactionFailures` /
 * `throwOnCallFailures`) and the `transactionHash` field on provider errors.
 */
export const QRL_TX_FAILURE_FLAGS_SUPPORTED = true

/**
 * Capability flag for downstream feature detection: builds exporting `true`
 * support the RPC compatibility surface (the `net_` and `web3_` methods,
 * block/tx index getters, qrl_coinbase/mining/syncing) and the
 * `allowUnlimitedContractSize` option.
 */
export const QRL_RPC_COMPAT_SUPPORTED = true

/**
 * Capability flag for downstream feature detection: builds exporting `true`
 * support execution tracing (`debug_traceCall`, `debug_traceTransaction`,
 * and the programmatic `traceCallFrames` / `traceTransactionFrames` APIs).
 */
export const QRL_DEBUG_TRACE_SUPPORTED = true

/**
 * Capability flag for downstream feature detection: builds exporting `true`
 * support filters (`qrl_newFilter` family), `qrl_pendingTransactions`, and
 * `qrl_sendRawTransaction` with an injected signer.
 */
export const QRL_RPC_COMPLETION_SUPPORTED = true

/**
 * Capability flag for downstream feature detection: builds exporting `true`
 * support `qrl_subscribe`/`qrl_unsubscribe` push notifications (via the
 * `onSubscriptionEvent` provider option) and five-minute polling-filter
 * expiry.
 */
export const QRL_SUBSCRIPTIONS_SUPPORTED = true
