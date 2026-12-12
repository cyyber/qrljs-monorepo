export const QRL_HASH_BYTES = 64
export const QRL_ROOT_BYTES = 64
export const QRL_LOG_TOPIC_BYTES = 64
export const QRL_LOGS_BLOOM_BYTES = 256
/** The largest size of a block: of its RLP, in bytes. */
export const QRL_MAX_BLOCK_SIZE = 7_864_320
/** The base fee of the first block of a chain that is not given one. */
export const QRL_INITIAL_BASE_FEE = 100_000_000_000n
/** The gas limit of a block is this many times the gas the base fee aims at. */
export const QRL_ELASTICITY_MULTIPLIER = 2n
/** The base fee moves by at most one part in this many from a block to the next. */
export const QRL_BASE_FEE_CHANGE_DENOMINATOR = 8n
/** The most bytes the extra data of a header may have. */
export const QRL_MAX_EXTRA_DATA_BYTES = 32
/** The lowest gas limit a block may have. */
export const QRL_MIN_GAS_LIMIT = 5000n
/** The highest gas limit a block may have. */
export const QRL_MAX_GAS_LIMIT = 20_000_000n
