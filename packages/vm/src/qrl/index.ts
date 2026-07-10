export * from './address.ts'
export * from './context.ts'
export * from './errors.ts'
export * from './localChain.ts'
export * from './result.ts'
export * from './provider.ts'
export * from './providerFormat.ts'
export * from './providerTypes.ts'
export * from './receipt.ts'
export * from './runTx.ts'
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
