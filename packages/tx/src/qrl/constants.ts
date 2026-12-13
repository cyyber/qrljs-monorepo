export const QRL_DYNAMIC_FEE_TX_TYPE = 0x02
export const QRL_DESCRIPTOR_BYTES = 3
export const QRL_ACCESS_LIST_STORAGE_KEY_BYTES = 64

/** The type of a wallet of ML-DSA-87 keys: the first byte of its descriptor. */
export const QRL_MLDSA87_WALLET_TYPE = 1
export const QRL_MLDSA87_PUBLIC_KEY_BYTES = 2592
export const QRL_MLDSA87_SIGNATURE_BYTES = 4627
export const QRL_SEED_BYTES = 48
export const QRL_EXTENDED_SEED_BYTES = QRL_DESCRIPTOR_BYTES + QRL_SEED_BYTES
/** The length of what a wallet signs: a Keccak-512 hash. */
export const QRL_SIGNING_DIGEST_BYTES = 64
