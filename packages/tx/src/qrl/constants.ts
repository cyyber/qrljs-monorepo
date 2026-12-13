export const DYNAMIC_FEE_TX_TYPE = 0x02
export const DESCRIPTOR_BYTES = 3
export const ACCESS_LIST_STORAGE_KEY_BYTES = 64

/** The type of a wallet of ML-DSA-87 keys: the first byte of its descriptor. */
export const MLDSA87_WALLET_TYPE = 1
export const MLDSA87_PUBLIC_KEY_BYTES = 2592
export const MLDSA87_SIGNATURE_BYTES = 4627
export const SEED_BYTES = 48
export const EXTENDED_SEED_BYTES = DESCRIPTOR_BYTES + SEED_BYTES
/** The length of what a wallet signs: a Keccak-512 hash. */
export const SIGNING_DIGEST_BYTES = 64
