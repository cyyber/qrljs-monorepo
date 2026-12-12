import { sha256 } from '@noble/hashes/sha2.js'
import { shake128, shake256 } from '@noble/hashes/sha3.js'

// XMSS as legacy QRL wallets use it (theQRL/qrllib): n = 32 and WOTS+ with
// w = 16, over SHA2-256, SHAKE128 or SHAKE256.
const N = 32
const WOTS_W = 16
const WOTS_LOG_W = 4
const WOTS_LEN1 = 64
const WOTS_LEN2 = 3
const WOTS_LEN = WOTS_LEN1 + WOTS_LEN2
const WOTS_KEY_BYTES = WOTS_LEN * N
const INDEX_BYTES = 4
const DESCRIPTOR_BYTES = 3

/** The qrllib extended public key: descriptor(3) || root(32) || public seed(32). */
export const QRL_XMSS_EXTENDED_PK_BYTES = DESCRIPTOR_BYTES + 2 * N
/** A signature without its authentication path: leaf index(4) || R(32) || WOTS+ signature. */
export const QRL_XMSS_SIGNATURE_BASE_BYTES = INDEX_BYTES + N + WOTS_KEY_BYTES
export const QRL_XMSS_MIN_HEIGHT = 4
export const QRL_XMSS_MAX_HEIGHT = 30

// Hash types of RFC 8391: the chaining function, the tree node function, the
// message hash and the pseudo-random function.
const HASH_F = 0
const HASH_H = 1
const HASH_MSG = 2
const HASH_PRF = 3

// Address words: the type, then the OTS or L-tree address, the chain address or
// tree height, the hash address or tree index, and the key-and-mask selector.
const ADDR_TYPE = 3
const ADDR_OTS_OR_LTREE = 4
const ADDR_CHAIN_OR_HEIGHT = 5
const ADDR_HASH_OR_INDEX = 6
const ADDR_KEY_AND_MASK = 7
const ADDR_TYPE_OTS = 0
const ADDR_TYPE_LTREE = 1
const ADDR_TYPE_NODE = 2

type Hash = (input: Uint8Array) => Uint8Array

// Indexed by the hash function nibble of the QRL descriptor.
const HASH_FUNCTIONS: readonly Hash[] = [
  (input) => sha256(input),
  (input) => shake128(input, { dkLen: N }),
  (input) => shake256(input, { dkLen: N }),
]

/**
 * Verifies an XMSS signature of a legacy QRL wallet with the semantics of
 * qrllib's XmssBase::verify, as go-qrl's xmssVerify precompile does: every
 * input qrllib rejects, by throwing or by returning false, is false here.
 */
export function verifyQRLLegacyXMSS(
  message: Uint8Array,
  signature: Uint8Array,
  extendedPK: Uint8Array,
): boolean {
  if (extendedPK.length !== QRL_XMSS_EXTENDED_PK_BYTES) {
    return false
  }
  if (signature.length > QRL_XMSS_SIGNATURE_BASE_BYTES + QRL_XMSS_MAX_HEIGHT * N) {
    return false
  }

  // QRL descriptor: the hash function in the low and the signature type in the
  // high nibble of byte 0, height / 2 in the low and the address format in the
  // high nibble of byte 1, and a reserved zero byte 2.
  if (extendedPK[2] !== 0) {
    return false
  }
  const hash = HASH_FUNCTIONS[extendedPK[0] & 0x0f]
  if (hash === undefined) {
    return false
  }
  // SHA256_2X is the only address format.
  if (extendedPK[1] >> 4 !== 0) {
    return false
  }
  // Signature type 0 is XMSS. Type 1 is a QRL multi-sig address, which has no
  // tree behind it and nothing to verify; everything else is unknown.
  if (extendedPK[0] >> 4 !== 0) {
    return false
  }
  const height = (extendedPK[1] & 0x0f) << 1
  if (height < QRL_XMSS_MIN_HEIGHT || height > QRL_XMSS_MAX_HEIGHT) {
    return false
  }

  // The signature size determines the height, which has to agree with the descriptor.
  if (
    signature.length < QRL_XMSS_SIGNATURE_BASE_BYTES ||
    (signature.length - INDEX_BYTES) % N !== 0
  ) {
    return false
  }
  if ((signature.length - QRL_XMSS_SIGNATURE_BASE_BYTES) / N !== height) {
    return false
  }

  // The leaf index has to address a leaf of the tree.
  const index = readUint32(signature, 0)
  if (index >= 2 ** height) {
    return false
  }

  const root = extendedPK.subarray(DESCRIPTOR_BYTES, DESCRIPTOR_BYTES + N)
  const pubSeed = extendedPK.subarray(DESCRIPTOR_BYTES + N)

  // The message is hashed under the key R || root || index.
  const hashKey = new Uint8Array(3 * N)
  hashKey.set(signature.subarray(INDEX_BYTES, INDEX_BYTES + N), 0)
  hashKey.set(root, N)
  writeUint32(hashKey, 3 * N - 4, index)
  const messageHash = coreHash(hash, HASH_MSG, hashKey, message)

  const otsAddr = newAddress(ADDR_TYPE_OTS)
  otsAddr[ADDR_OTS_OR_LTREE] = index
  const wotsPK = wotsPKFromSignature(
    hash,
    signature.subarray(INDEX_BYTES + N, QRL_XMSS_SIGNATURE_BASE_BYTES),
    messageHash,
    pubSeed,
    otsAddr,
  )

  const lTreeAddr = newAddress(ADDR_TYPE_LTREE)
  lTreeAddr[ADDR_OTS_OR_LTREE] = index
  const leaf = lTree(hash, wotsPK, pubSeed, lTreeAddr)

  const computedRoot = rootFromAuthPath(
    hash,
    leaf,
    index,
    signature.subarray(QRL_XMSS_SIGNATURE_BASE_BYTES),
    height,
    pubSeed,
    newAddress(ADDR_TYPE_NODE),
  )

  // Nothing here is secret, so the comparison need not be constant-time.
  for (let i = 0; i < N; i++) {
    if (computedRoot[i] !== root[i]) {
      return false
    }
  }
  return true
}

function newAddress(type: number): Uint32Array {
  const addr = new Uint32Array(8)
  addr[ADDR_TYPE] = type
  return addr
}

function addressBytes(addr: Uint32Array): Uint8Array {
  const out = new Uint8Array(4 * addr.length)
  for (let i = 0; i < addr.length; i++) {
    writeUint32(out, 4 * i, addr[i])
  }
  return out
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  )
}

function writeUint32(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 24) & 0xff
  out[offset + 1] = (value >>> 16) & 0xff
  out[offset + 2] = (value >>> 8) & 0xff
  out[offset + 3] = value & 0xff
}

/** H(toByte(type, 32) || key || input). */
function coreHash(hash: Hash, type: number, key: Uint8Array, input: Uint8Array): Uint8Array {
  const buffer = new Uint8Array(N + key.length + input.length)
  buffer[N - 1] = type
  buffer.set(key, N)
  buffer.set(input, N + key.length)
  return hash(buffer)
}

function prf(hash: Hash, pubSeed: Uint8Array, addr: Uint32Array, keyAndMask: number): Uint8Array {
  addr[ADDR_KEY_AND_MASK] = keyAndMask
  return coreHash(hash, HASH_PRF, pubSeed, addressBytes(addr))
}

/** The chaining function: one n-byte input, masked and hashed under a key. */
function hashF(hash: Hash, input: Uint8Array, pubSeed: Uint8Array, addr: Uint32Array): Uint8Array {
  const key = prf(hash, pubSeed, addr, 0)
  const bitMask = prf(hash, pubSeed, addr, 1)
  const buffer = new Uint8Array(N)
  for (let i = 0; i < N; i++) {
    buffer[i] = input[i] ^ bitMask[i]
  }
  return coreHash(hash, HASH_F, key, buffer)
}

/** The tree node function: two n-byte children, masked and hashed under a key. */
function hashH(hash: Hash, input: Uint8Array, pubSeed: Uint8Array, addr: Uint32Array): Uint8Array {
  const key = prf(hash, pubSeed, addr, 0)
  const leftMask = prf(hash, pubSeed, addr, 1)
  const rightMask = prf(hash, pubSeed, addr, 2)
  const buffer = new Uint8Array(2 * N)
  for (let i = 0; i < N; i++) {
    buffer[i] = input[i] ^ leftMask[i]
    buffer[N + i] = input[N + i] ^ rightMask[i]
  }
  return coreHash(hash, HASH_H, key, buffer)
}

function chain(
  hash: Hash,
  input: Uint8Array,
  start: number,
  steps: number,
  pubSeed: Uint8Array,
  addr: Uint32Array,
): Uint8Array {
  let out: Uint8Array = input
  for (let i = start; i < start + steps && i < WOTS_W; i++) {
    addr[ADDR_HASH_OR_INDEX] = i
    out = hashF(hash, out, pubSeed, addr)
  }
  return out
}

/** Splits the leading bytes of the input into `length` base-w digits. */
function baseW(input: Uint8Array, length: number): Uint8Array {
  const output = new Uint8Array(length)
  let inputIndex = 0
  let total = 0
  let bits = 0
  for (let consumed = 0; consumed < length; consumed++) {
    if (bits === 0) {
      total = input[inputIndex++]
      bits = 8
    }
    bits -= WOTS_LOG_W
    output[consumed] = (total >> bits) & (WOTS_W - 1)
  }
  return output
}

/** Completes every WOTS+ chain of the signature, giving the one-time public key. */
function wotsPKFromSignature(
  hash: Hash,
  signature: Uint8Array,
  messageHash: Uint8Array,
  pubSeed: Uint8Array,
  addr: Uint32Array,
): Uint8Array {
  const digits = new Uint8Array(WOTS_LEN)
  digits.set(baseW(messageHash, WOTS_LEN1), 0)

  let checksum = 0
  for (let i = 0; i < WOTS_LEN1; i++) {
    checksum += WOTS_W - 1 - digits[i]
  }
  // The checksum is left-aligned in its bytes before it is split into digits.
  const checksumBits = WOTS_LEN2 * WOTS_LOG_W
  checksum <<= 8 - (checksumBits % 8)
  const checksumBytes = new Uint8Array((checksumBits + 7) >> 3)
  for (let i = checksumBytes.length - 1; i >= 0; i--) {
    checksumBytes[i] = checksum & 0xff
    checksum >>>= 8
  }
  digits.set(baseW(checksumBytes, WOTS_LEN2), WOTS_LEN1)

  const pk = new Uint8Array(WOTS_KEY_BYTES)
  for (let i = 0; i < WOTS_LEN; i++) {
    addr[ADDR_CHAIN_OR_HEIGHT] = i
    pk.set(
      chain(
        hash,
        signature.subarray(i * N, (i + 1) * N),
        digits[i],
        WOTS_W - 1 - digits[i],
        pubSeed,
        addr,
      ),
      i * N,
    )
  }
  return pk
}

/** Compresses the WOTS+ public key into one leaf. The key is overwritten. */
function lTree(hash: Hash, wotsPK: Uint8Array, pubSeed: Uint8Array, addr: Uint32Array): Uint8Array {
  let nodes = WOTS_LEN
  let height = 0
  addr[ADDR_CHAIN_OR_HEIGHT] = height
  while (nodes > 1) {
    const pairs = nodes >> 1
    for (let i = 0; i < pairs; i++) {
      addr[ADDR_HASH_OR_INDEX] = i
      wotsPK.set(hashH(hash, wotsPK.subarray(2 * i * N, 2 * (i + 1) * N), pubSeed, addr), i * N)
    }
    if ((nodes & 1) === 1) {
      // An odd node moves up a level unchanged.
      wotsPK.copyWithin(pairs * N, (nodes - 1) * N, nodes * N)
      nodes = pairs + 1
    } else {
      nodes = pairs
    }
    height++
    addr[ADDR_CHAIN_OR_HEIGHT] = height
  }
  return wotsPK.slice(0, N)
}

/** Walks the authentication path from the leaf up to the root it implies. */
function rootFromAuthPath(
  hash: Hash,
  leaf: Uint8Array,
  leafIndexInput: number,
  authPath: Uint8Array,
  height: number,
  pubSeed: Uint8Array,
  addr: Uint32Array,
): Uint8Array {
  let leafIndex = leafIndexInput
  const buffer = new Uint8Array(2 * N)
  // An odd node is a right child, so its sibling from the path goes to the left.
  if ((leafIndex & 1) === 1) {
    buffer.set(authPath.subarray(0, N), 0)
    buffer.set(leaf, N)
  } else {
    buffer.set(leaf, 0)
    buffer.set(authPath.subarray(0, N), N)
  }

  for (let level = 0; level < height - 1; level++) {
    addr[ADDR_CHAIN_OR_HEIGHT] = level
    leafIndex >>>= 1
    addr[ADDR_HASH_OR_INDEX] = leafIndex
    const node = hashH(hash, buffer, pubSeed, addr)
    const sibling = authPath.subarray((level + 1) * N, (level + 2) * N)
    if ((leafIndex & 1) === 1) {
      buffer.set(sibling, 0)
      buffer.set(node, N)
    } else {
      buffer.set(node, 0)
      buffer.set(sibling, N)
    }
  }

  addr[ADDR_CHAIN_OR_HEIGHT] = height - 1
  leafIndex >>>= 1
  addr[ADDR_HASH_OR_INDEX] = leafIndex
  return hashH(hash, buffer, pubSeed, addr)
}
