export const QRL_ADDRESS_BYTES = 64
export const QRL_ADDRESS_HEX_LENGTH = QRL_ADDRESS_BYTES * 2
export const QRL_ADDRESS_PREFIX = 'Q'

/**
 * Address observed by local development tooling for contract console
 * logging. The low bytes spell ASCII "qrl.console.log". The address has no
 * code on any network, so calls to it succeed with empty return data
 * everywhere; only local tooling attaches an observer to surface the logs.
 */
export const QRL_CONSOLE_LOG_ADDRESS_HEX =
  '0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000071726c2e636f6e736f6c652e6c6f67'
