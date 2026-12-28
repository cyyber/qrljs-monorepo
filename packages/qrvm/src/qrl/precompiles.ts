import { sha256, sha512 } from '@noble/hashes/sha2.js'
import { shake256 } from '@noble/hashes/sha3.js'
import {
  cryptoSignVerify,
  CryptoPublicKeyBytes as MLDSA87_PUBLIC_KEY_BYTES,
  CryptoBytes as MLDSA87_SIGNATURE_BYTES,
  validatePublicKey,
} from '@theqrl/mldsa87'
import { bytesToBigInt, qrl } from '@theqrl/util'

import { VMError } from './errors.ts'
import type { ExecutionResult } from './result.ts'
import { WORD_BYTES } from './uint512.ts'
import {
  verifyLegacyXMSS,
  XMSS_EXTENDED_PK_BYTES,
  XMSS_MAX_HEIGHT,
  XMSS_MIN_HEIGHT,
} from './xmss.ts'

const PRECOMPILE_DEPOSIT_ROOT = 0x01
const PRECOMPILE_SHA256 = 0x02
const PRECOMPILE_MLDSA87_VERIFY = 0x03
const PRECOMPILE_IDENTITY = 0x04
const PRECOMPILE_BIG_MODEXP = 0x05
const PRECOMPILE_SHAKE256 = 0x06
const PRECOMPILE_XMSS_VERIFY = 0x07
const PRECOMPILE_SHA512 = 0x08
const PRECOMPILE_IDS = [
  PRECOMPILE_DEPOSIT_ROOT,
  PRECOMPILE_SHA256,
  PRECOMPILE_MLDSA87_VERIFY,
  PRECOMPILE_IDENTITY,
  PRECOMPILE_BIG_MODEXP,
  PRECOMPILE_SHAKE256,
  PRECOMPILE_XMSS_VERIFY,
  PRECOMPILE_SHA512,
]

const SHA256_BASE_GAS = 60n
const SHA256_PER_WORD_GAS = 12n
const SHA512_BASE_GAS = 60n
const SHA512_PER_WORD_GAS = 12n
const IDENTITY_BASE_GAS = 15n
const IDENTITY_PER_WORD_GAS = 3n
const SHAKE256_BASE_GAS = 240n
const SHAKE256_PER_WORD_GAS = 48n
const SHAKE256_OUTPUT_BYTES = 64
const DEPOSIT_ROOT_GAS = 18000n
const MLDSA87_VERIFY_GAS = 125000n
// digest(64) || public key(2592) || signature(4627) || context length(1) || context
const MLDSA87_VERIFY_PUBLIC_KEY_OFFSET = WORD_BYTES
const MLDSA87_VERIFY_SIGNATURE_OFFSET = MLDSA87_VERIFY_PUBLIC_KEY_OFFSET + MLDSA87_PUBLIC_KEY_BYTES
const MLDSA87_VERIFY_CONTEXT_LENGTH_OFFSET =
  MLDSA87_VERIFY_SIGNATURE_OFFSET + MLDSA87_SIGNATURE_BYTES
const MLDSA87_VERIFY_CONTEXT_OFFSET = MLDSA87_VERIFY_CONTEXT_LENGTH_OFFSET + 1
// message length(4, big-endian) || message || signature || extended public key(67)
const XMSS_VERIFY_MESSAGE_LENGTH_BYTES = 4
// One hash of an XMSS verification is priced like a SHA256 call over its at
// most three-word input.
const XMSS_VERIFY_HASH_GAS = SHA256_BASE_GAS + 3n * SHA256_PER_WORD_GAS
// The 67 WOTS+ chains take at most 15 steps of three hashes each, and
// compressing them into a leaf hashes 66 tree nodes of four hashes each.
const XMSS_VERIFY_FIXED_HASHES = 67 * 15 * 3 + 66 * 4
const XMSS_VERIFY_HASHES_PER_LEVEL = 4
// The message is hashed behind toByte(type) || R || root || index.
const XMSS_VERIFY_MESSAGE_HASH_KEY_BYTES = 4 * 32
const BIG_MODEXP_MIN_GAS = 500n
// EIP-7823: the base, the exponent and the modulus are at most 8192 bits long.
const BIG_MODEXP_MAX_LENGTH = 1024n
const UINT64_MAX = 2n ** 64n - 1n

const SSZ_CHUNK_BYTES = sha512.outputLen
const ZERO_CHUNK = new Uint8Array(SSZ_CHUNK_BYTES)

export function isPrecompile(address: qrl.Address): boolean {
  return PRECOMPILE_IDS.includes(precompileId(address))
}

/** The addresses of the precompiles, which are warm from the start of a transaction. */
export function precompileAddresses(): qrl.Address[] {
  return PRECOMPILE_IDS.map((id) => {
    const bytes = new Uint8Array(qrl.ADDRESS_BYTES)
    bytes[bytes.length - 1] = id
    return qrl.Address.fromBytes(bytes)
  })
}

export function runPrecompile(
  address: qrl.Address,
  input: Uint8Array,
  gasLimit: bigint,
  gasRefund: bigint,
): ExecutionResult {
  const gasUsed = precompileGas(address, input)
  if (gasUsed > gasLimit) {
    return {
      returnValue: new Uint8Array(0),
      gasUsed: gasLimit,
      gasRemaining: 0n,
      gasRefund: 0n,
      exceptionError: new VMError('QRL out of gas'),
    }
  }

  let returnValue: Uint8Array
  try {
    returnValue = precompileOutput(address, input)
  } catch (error) {
    // A precompile that rejects its input consumes all the gas of the call.
    return {
      returnValue: new Uint8Array(0),
      gasUsed: gasLimit,
      gasRemaining: 0n,
      gasRefund: 0n,
      exceptionError: error instanceof VMError ? error : new VMError((error as Error).message),
    }
  }

  return {
    returnValue,
    gasUsed,
    gasRemaining: gasLimit - gasUsed,
    gasRefund,
  }
}

export function precompileGas(address: qrl.Address, input: Uint8Array): bigint {
  switch (precompileId(address)) {
    case PRECOMPILE_DEPOSIT_ROOT:
      return DEPOSIT_ROOT_GAS
    case PRECOMPILE_SHA256:
      return wordGas(input.length) * SHA256_PER_WORD_GAS + SHA256_BASE_GAS
    case PRECOMPILE_MLDSA87_VERIFY:
      return MLDSA87_VERIFY_GAS
    case PRECOMPILE_IDENTITY:
      return wordGas(input.length) * IDENTITY_PER_WORD_GAS + IDENTITY_BASE_GAS
    case PRECOMPILE_BIG_MODEXP:
      return bigModExpGas(input)
    case PRECOMPILE_SHAKE256:
      return wordGas(input.length) * SHAKE256_PER_WORD_GAS + SHAKE256_BASE_GAS
    case PRECOMPILE_XMSS_VERIFY:
      return xmssVerifyGas(input)
    case PRECOMPILE_SHA512:
      return wordGas(input.length) * SHA512_PER_WORD_GAS + SHA512_BASE_GAS
    default:
      throw new VMError('Unsupported QRL precompile')
  }
}

function precompileOutput(address: qrl.Address, input: Uint8Array): Uint8Array {
  switch (precompileId(address)) {
    case PRECOMPILE_DEPOSIT_ROOT:
      return depositRoot(input)
    case PRECOMPILE_SHA256:
      return Uint8Array.from(sha256(input))
    case PRECOMPILE_MLDSA87_VERIFY:
      return mldsa87Verify(input)
    case PRECOMPILE_IDENTITY:
      return new Uint8Array(input)
    case PRECOMPILE_BIG_MODEXP:
      return bigModExp(input)
    case PRECOMPILE_SHAKE256:
      // SHAKE256 with a fixed 512-bit output: one VM word.
      return shake256(input, { dkLen: SHAKE256_OUTPUT_BYTES })
    case PRECOMPILE_XMSS_VERIFY:
      return xmssVerify(input)
    case PRECOMPILE_SHA512:
      return Uint8Array.from(sha512(input))
    default:
      throw new VMError('Unsupported QRL precompile')
  }
}

function precompileId(address: qrl.Address): number {
  const bytes = address.toBytes()
  for (let i = 0; i < bytes.length - 1; i++) {
    if (bytes[i] !== 0) {
      return -1
    }
  }
  return bytes[bytes.length - 1]
}

function wordGas(sizeBytes: number): bigint {
  return sizeBytes === 0 ? 0n : (BigInt(sizeBytes) + BigInt(WORD_BYTES) - 1n) / BigInt(WORD_BYTES)
}

function bigModExpGas(input: Uint8Array): bigint {
  const baseLen = bytesToBigInt(getData(input, 0, 32))
  const expLen = bytesToBigInt(getData(input, 32, 32))
  const modLen = bytesToBigInt(getData(input, 64, 32))
  const payload = input.length > 96 ? input.slice(96) : new Uint8Array(0)

  let expHead: bigint
  if (BigInt(payload.length) <= baseLen) {
    expHead = 0n
  } else if (expLen > 32n) {
    expHead = bytesToBigInt(getData(payload, baseLen, 32n))
  } else {
    expHead = bytesToBigInt(getData(payload, baseLen, expLen))
  }

  // EIP-7883, as in go-qrl: 16 gas per exponent byte beyond the first 32, a
  // multiplication complexity of 16 up to 32 bytes and of 2 * ceil(x / 8)^2
  // above, no divisor, and a minimum of 500 gas.
  const msb = expHead === 0n ? 0n : BigInt(expHead.toString(2).length - 1)
  const adjustedExpLen = (expLen > 32n ? (expLen - 32n) * 16n : 0n) + msb
  const maxLen = baseLen > modLen ? baseLen : modLen
  const multComplexity = maxLen <= 32n ? 16n : 2n * ((maxLen + 7n) / 8n) ** 2n
  const gas = multComplexity * (adjustedExpLen > 1n ? adjustedExpLen : 1n)
  if (gas > UINT64_MAX) {
    return UINT64_MAX
  }
  return gas < BIG_MODEXP_MIN_GAS ? BIG_MODEXP_MIN_GAS : gas
}

function bigModExp(input: Uint8Array): Uint8Array {
  const baseLen = bytesToBigInt(getData(input, 0, 32))
  const expLen = bytesToBigInt(getData(input, 32, 32))
  const modLen = bytesToBigInt(getData(input, 64, 32))
  if (
    baseLen > BIG_MODEXP_MAX_LENGTH ||
    expLen > BIG_MODEXP_MAX_LENGTH ||
    modLen > BIG_MODEXP_MAX_LENGTH
  ) {
    throw new VMError('QRL modexp base, exponent or modulus length exceeds 1024 bytes')
  }
  const payload = input.length > 96 ? input.slice(96) : new Uint8Array(0)

  if (baseLen === 0n && modLen === 0n) {
    return new Uint8Array(0)
  }

  const base = bytesToBigInt(getData(payload, 0, baseLen))
  const exp = bytesToBigInt(getData(payload, baseLen, expLen))
  const mod = bytesToBigInt(getData(payload, baseLen + expLen, modLen))
  if (mod === 0n) {
    return leftPad(new Uint8Array(0), Number(modLen))
  }

  const value = modPow(base, exp, mod)
  return leftPad(bigIntToBytes(value), Number(modLen))
}

function modPow(baseInput: bigint, exponentInput: bigint, modulus: bigint): bigint {
  // Reduced, so that a zero exponent gives 0 modulo 1.
  let result = 1n % modulus
  let base = baseInput % modulus
  let exponent = exponentInput
  while (exponent > 0n) {
    if ((exponent & 1n) === 1n) {
      result = (result * base) % modulus
    }
    exponent >>= 1n
    base = (base * base) % modulus
  }
  return result
}

/**
 * Verifies an ML-DSA-87 signature over a 64-byte message representative, as
 * go-qrl's mldsa87Verify does. The output is the word 1 when the signature
 * verifies and empty otherwise, malformed input included.
 */
function mldsa87Verify(input: Uint8Array): Uint8Array {
  if (input.length < MLDSA87_VERIFY_CONTEXT_OFFSET) {
    return new Uint8Array(0)
  }
  const context = input.slice(MLDSA87_VERIFY_CONTEXT_OFFSET)
  if (context.length !== input[MLDSA87_VERIFY_CONTEXT_LENGTH_OFFSET]) {
    return new Uint8Array(0)
  }

  const digest = input.slice(0, MLDSA87_VERIFY_PUBLIC_KEY_OFFSET)
  const publicKey = input.slice(MLDSA87_VERIFY_PUBLIC_KEY_OFFSET, MLDSA87_VERIFY_SIGNATURE_OFFSET)
  // The key comes straight from calldata. ML-DSA verification does not
  // validate keys, so a weak key, under which anyone can compute a signature
  // that verifies, has to be rejected here.
  if (!validatePublicKey(publicKey).ok) {
    return new Uint8Array(0)
  }

  const signature = input.slice(
    MLDSA87_VERIFY_SIGNATURE_OFFSET,
    MLDSA87_VERIFY_CONTEXT_LENGTH_OFFSET,
  )
  return cryptoSignVerify(signature, digest, publicKey, context) ? trueWord() : new Uint8Array(0)
}

/**
 * Prices every hash an XMSS verification performs, for the worst case number
 * of WOTS+ chaining steps, plus the message hash. The tree height is read from
 * the key descriptor (the maximum height if it is malformed) and the message
 * length from the prefix, capped by the input actually supplied.
 */
function xmssVerifyGas(input: Uint8Array): bigint {
  let height = XMSS_MAX_HEIGHT
  if (input.length >= XMSS_EXTENDED_PK_BYTES) {
    const descriptorHeight = (input[input.length - XMSS_EXTENDED_PK_BYTES + 1] & 0x0f) << 1
    if (descriptorHeight >= XMSS_MIN_HEIGHT && descriptorHeight <= XMSS_MAX_HEIGHT) {
      height = descriptorHeight
    }
  }
  let messageLength = 0
  if (input.length >= XMSS_VERIFY_MESSAGE_LENGTH_BYTES) {
    messageLength = Math.min(
      xmssVerifyMessageLength(input),
      input.length - XMSS_VERIFY_MESSAGE_LENGTH_BYTES,
    )
  }
  const hashes = XMSS_VERIFY_FIXED_HASHES + XMSS_VERIFY_HASHES_PER_LEVEL * height
  return (
    XMSS_VERIFY_HASH_GAS * BigInt(hashes) +
    SHA256_BASE_GAS +
    SHA256_PER_WORD_GAS * wordGas(XMSS_VERIFY_MESSAGE_HASH_KEY_BYTES + messageLength)
  )
}

/**
 * Verifies an XMSS signature of a legacy QRL wallet, as go-qrl's xmssVerify
 * does. The key is the trailing 67 bytes and the message is delimited by its
 * length prefix, so the signature is whatever lies between them. The output is
 * the word 1 when the signature verifies and empty otherwise, malformed input
 * included.
 */
function xmssVerify(input: Uint8Array): Uint8Array {
  if (input.length < XMSS_VERIFY_MESSAGE_LENGTH_BYTES + XMSS_EXTENDED_PK_BYTES) {
    return new Uint8Array(0)
  }
  const messageEnd = XMSS_VERIFY_MESSAGE_LENGTH_BYTES + xmssVerifyMessageLength(input)
  const keyStart = input.length - XMSS_EXTENDED_PK_BYTES
  if (messageEnd > keyStart) {
    return new Uint8Array(0)
  }
  return verifyLegacyXMSS(
    input.subarray(XMSS_VERIFY_MESSAGE_LENGTH_BYTES, messageEnd),
    input.subarray(messageEnd, keyStart),
    input.subarray(keyStart),
  )
    ? trueWord()
    : new Uint8Array(0)
}

function xmssVerifyMessageLength(input: Uint8Array): number {
  return new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(0, false)
}

function trueWord(): Uint8Array {
  const word = new Uint8Array(WORD_BYTES)
  word[WORD_BYTES - 1] = 1
  return word
}

// The SHA-512 SSZ root of the deposit data. As in go-qrl, the input is its
// fields concatenated without padding in SSZ field order.
//
//   pubkey(2592) || withdrawal_recipient(64) || amount(8, little-endian) ||
//   randao_commitment(64) || signature(4627)
function depositRoot(input: Uint8Array): Uint8Array {
  const publicKey = getData(input, 0, 2592)
  const withdrawalRecipient = getData(input, 2592, 64)
  const amount = getData(input, 2656, 8)
  const randaoCommitment = getData(input, 2664, 64)
  const signature = getData(input, 2728, 4627)

  return merkleize([
    merkleize(chunks(publicKey)),
    withdrawalRecipient,
    getData(amount, 0, SSZ_CHUNK_BYTES),
    randaoCommitment,
    merkleize(chunks(signature)),
  ])
}

function chunks(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  for (let offset = 0; offset < bytes.length; offset += SSZ_CHUNK_BYTES) {
    out.push(getData(bytes, offset, SSZ_CHUNK_BYTES))
  }
  return out.length === 0 ? [ZERO_CHUNK] : out
}

function merkleize(leavesInput: Uint8Array[]): Uint8Array {
  let leaves: Uint8Array<ArrayBufferLike>[] = leavesInput.map((leaf) => {
    if (leaf.length !== SSZ_CHUNK_BYTES) {
      throw new VMError('QRL depositroot SSZ leaf must be 64 bytes')
    }
    return new Uint8Array(leaf)
  })

  const targetLength = nextPowerOfTwo(leaves.length)
  while (leaves.length < targetLength) {
    leaves.push(ZERO_CHUNK)
  }

  const pair = new Uint8Array(2 * SSZ_CHUNK_BYTES)
  while (leaves.length > 1) {
    const next: Uint8Array<ArrayBufferLike>[] = []
    for (let i = 0; i < leaves.length; i += 2) {
      pair.set(leaves[i])
      pair.set(leaves[i + 1], SSZ_CHUNK_BYTES)
      next.push(sha512(pair))
    }
    leaves = next
  }
  return leaves[0]
}

function nextPowerOfTwo(value: number): number {
  let power = 1
  while (power < value) {
    power *= 2
  }
  return power
}

function getData(
  input: Uint8Array,
  offsetInput: bigint | number,
  sizeInput: bigint | number,
): Uint8Array {
  const offset = Number(offsetInput)
  const size = Number(sizeInput)
  const output = new Uint8Array(size)
  if (offset < input.length) {
    output.set(input.slice(offset, offset + size))
  }
  return output
}

function bigIntToBytes(value: bigint): Uint8Array {
  if (value === 0n) {
    return new Uint8Array(0)
  }
  let hex = value.toString(16)
  if (hex.length % 2 !== 0) {
    hex = `0${hex}`
  }
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function leftPad(bytes: Uint8Array, length: number): Uint8Array {
  if (bytes.length >= length) {
    return bytes.slice(bytes.length - length)
  }
  const out = new Uint8Array(length)
  out.set(bytes, length - bytes.length)
  return out
}
