import { keccak_512, shake256 } from '@noble/hashes/sha3.js'
import { RLP } from '@theqrl/rlp'

import { bytesToHex, equalsBytes, hexToBytes } from '../bytes.ts'
import { QRLJSErrorWithoutCode } from '../errors.ts'

import { ADDRESS_BYTES, ADDRESS_HEX_LENGTH, ADDRESS_PREFIX } from './constants.ts'

import type { Input } from '@theqrl/rlp'
import type { PrefixedHexString } from '../types.ts'

const ADDRESS_RE = new RegExp(`^${ADDRESS_PREFIX}[0-9a-fA-F]{${ADDRESS_HEX_LENGTH}}$`)
const HEX_RE = new RegExp(`^0x[0-9a-fA-F]{${ADDRESS_HEX_LENGTH}}$`)
const CONTRACT_ADDRESS_DOMAIN = new TextEncoder().encode('QRL-ADDR-v1')
const CREATE2_INIT_CODE_HASH_BYTES = 64
const UINT64_MAX = 2n ** 64n - 1n

/**
 * Handling and validating QRL 64-byte addresses.
 */
export class Address {
  public readonly bytes: Uint8Array

  private constructor(bytes: Uint8Array) {
    assertAddressBytes(bytes)
    this.bytes = new Uint8Array(bytes)
  }

  /**
   * Returns a QRL address from a 64-byte array.
   */
  static fromBytes(bytes: Uint8Array): Address {
    return new Address(bytes)
  }

  /**
   * Returns a QRL address from a 0x-prefixed 128-character hex string.
   */
  static fromHex(hex: string): Address {
    if (!HEX_RE.test(hex)) {
      throw QRLJSErrorWithoutCode(`Invalid QRL address hex input=${hex}`)
    }
    return new Address(hexToBytes(hex as PrefixedHexString))
  }

  /**
   * Returns a QRL address from a Q-prefixed address string.
   */
  static fromString(value: string): Address {
    if (!isValidAddress(value)) {
      throw QRLJSErrorWithoutCode(`Invalid QRL address input=${value}`)
    }
    return new Address(hexToBytes(`0x${value.slice(1)}` as PrefixedHexString))
  }

  /**
   * Returns the zero QRL address.
   */
  static zero(): Address {
    return new Address(new Uint8Array(ADDRESS_BYTES))
  }

  /**
   * Is address equal to another.
   */
  equals(address: Address): boolean {
    return equalsBytes(this.bytes, address.bytes)
  }

  /**
   * Is address zero.
   */
  isZero(): boolean {
    return this.equals(Address.zero())
  }

  /**
   * Returns a new Uint8Array representation of address.
   */
  toBytes(): Uint8Array {
    return new Uint8Array(this.bytes)
  }

  /**
   * Returns a 0x-prefixed lowercase hex encoding of address bytes.
   */
  toHex(): PrefixedHexString {
    return bytesToHex(this.bytes)
  }

  /**
   * Returns the canonical QIP-55 mixed-case QRL address string.
   */
  toString(): string {
    return toChecksumAddress(this.bytes)
  }
}

/**
 * Checks whether bytes can represent a QRL 64-byte address.
 */
export function assertAddressBytes(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array)) {
    throw QRLJSErrorWithoutCode('QRL address bytes must be Uint8Array')
  }
  if (bytes.length !== ADDRESS_BYTES) {
    throw QRLJSErrorWithoutCode(`Invalid QRL address length=${bytes.length}`)
  }
}

/**
 * Checks whether a string is a valid Q-prefixed QRL 64-byte address.
 *
 * Lowercase and uppercase address bodies are accepted as compatibility forms.
 * Mixed-case address bodies must match the QIP-55 SHAKE-256 checksum.
 */
export function isValidAddress(value: string): boolean {
  if (typeof value !== 'string' || !ADDRESS_RE.test(value)) {
    return false
  }

  const body = value.slice(1)
  if (body === body.toLowerCase() || body === body.toUpperCase()) {
    return true
  }

  return value === toChecksumAddress(hexToBytes(`0x${body}` as PrefixedHexString))
}

export function addressFromBytes(bytes: Uint8Array): Address {
  return Address.fromBytes(bytes)
}

export function addressFromHex(hex: string): Address {
  return Address.fromHex(hex)
}

export function createContractAddress(sender: Address, nonce: bigint): Address {
  if (nonce < 0n || nonce > UINT64_MAX) {
    throw QRLJSErrorWithoutCode(`Invalid QRL contract nonce=${nonce.toString()}`)
  }
  const encoded = RLP.encode([sender.toBytes(), nonce] as Input)
  return Address.fromBytes(contractAddressHash(encoded))
}

export function createContractAddress2(
  sender: Address,
  salt64: Uint8Array,
  initCodeHash: Uint8Array,
): Address {
  if (salt64.length !== ADDRESS_BYTES) {
    throw QRLJSErrorWithoutCode(`Invalid QRL CREATE2 salt length=${salt64.length}`)
  }
  // The Keccak-512 hash of the init code.
  if (initCodeHash.length !== CREATE2_INIT_CODE_HASH_BYTES) {
    throw QRLJSErrorWithoutCode(`Invalid QRL CREATE2 init code hash length=${initCodeHash.length}`)
  }
  return Address.fromBytes(
    contractAddressHash(new Uint8Array([0xff]), sender.toBytes(), salt64, initCodeHash),
  )
}

function contractAddressHash(...parts: Uint8Array[]): Uint8Array {
  const hasher = keccak_512.create()
  hasher.update(CONTRACT_ADDRESS_DOMAIN)
  for (const part of parts) {
    hasher.update(part)
  }
  return hasher.digest()
}

function toChecksumAddress(bytes: Uint8Array): string {
  assertAddressBytes(bytes)

  const lowerBody = bytesToHex(bytes).slice(2)
  const checksum = shake256
    .create({ dkLen: ADDRESS_BYTES })
    .update(new TextEncoder().encode(lowerBody))
    .digest()

  let out = ADDRESS_PREFIX
  for (let i = 0; i < lowerBody.length; i++) {
    const char = lowerBody[i]
    if (char >= 'a' && char <= 'f') {
      let nibble = checksum[Math.floor(i / 2)]
      if (i % 2 === 0) {
        nibble >>= 4
      } else {
        nibble &= 0x0f
      }
      out += nibble >= 8 ? char.toUpperCase() : char
    } else {
      out += char
    }
  }
  return out
}
