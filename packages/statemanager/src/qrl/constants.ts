import { hexToBytes } from '@theqrl/util'

import type { PrefixedHexString } from '@theqrl/util'

export const QRL_STATE_NONCE_MAX = 2n ** 64n - 1n
export const QRL_STORAGE_KEY_BYTES = 64
export const QRL_STORAGE_VALUE_BYTES = 64
export const QRL_STATE_HASH_BYTES = 64

// Keccak-512 of the RLP of an empty string: the root of an empty trie.
export const QRL_EMPTY_ROOT_HASH = hexToBytes(
  `0x${
    'a088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc6' +
    '29084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e'
  }` as PrefixedHexString,
)

// Keccak-512 of no bytes: the code hash of an account without code.
export const QRL_EMPTY_CODE_HASH = hexToBytes(
  `0x${
    '0eab42de4c3ceb9235fc91acffe746b29c29a8c366b7c60e4e67c466f36a4304' +
    'c00fa9caf9d87976ba469bcbe06713b435f091ef2769fb160cdab33d3670680e'
  }` as PrefixedHexString,
)
