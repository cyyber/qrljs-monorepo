import { VMError } from './errors.ts'

export const WORD_BITS = 512n
export const WORD_BYTES = 64
export const WORD_MOD = 1n << WORD_BITS
export const WORD_MAX = WORD_MOD - 1n
const SIGN_BIT = 1n << (WORD_BITS - 1n)

export class Uint512 {
  private readonly value: bigint

  private constructor(value: bigint) {
    this.value = moduloWord(value)
  }

  public static zero(): Uint512 {
    return new Uint512(0n)
  }

  public static one(): Uint512 {
    return new Uint512(1n)
  }

  public static fromBigInt(value: bigint): Uint512 {
    return new Uint512(value)
  }

  public static fromBytes(bytes: Uint8Array): Uint512 {
    if (bytes.length > WORD_BYTES) {
      throw new VMError(`QRL uint512 byte length exceeds 64 bytes: ${bytes.length}`)
    }
    let value = 0n
    for (const byte of bytes) {
      value = (value << 8n) + BigInt(byte)
    }
    return new Uint512(value)
  }

  public toBigInt(): bigint {
    return this.value
  }

  public toBytes32(): Uint8Array {
    return bigintToBytes(this.value & ((1n << 256n) - 1n), 32)
  }

  public toBytes64(): Uint8Array {
    return bigintToBytes(this.value, WORD_BYTES)
  }

  public isZero(): boolean {
    return this.value === 0n
  }

  /** Counts the leading zero bits of the 512-bit word: 512 for zero. */
  public clz(): Uint512 {
    const bitLength = this.value === 0n ? 0 : this.value.toString(2).length
    return new Uint512(WORD_BITS - BigInt(bitLength))
  }

  public add(other: Uint512): Uint512 {
    return new Uint512(this.value + other.value)
  }

  public sub(other: Uint512): Uint512 {
    return new Uint512(this.value - other.value)
  }

  public mul(other: Uint512): Uint512 {
    return new Uint512(this.value * other.value)
  }

  public div(other: Uint512): Uint512 {
    return other.isZero() ? Uint512.zero() : new Uint512(this.value / other.value)
  }

  public mod(other: Uint512): Uint512 {
    return other.isZero() ? Uint512.zero() : new Uint512(this.value % other.value)
  }

  public sdiv(other: Uint512): Uint512 {
    const dividend = this.toSignedBigInt()
    const divisor = other.toSignedBigInt()
    if (divisor === 0n) {
      return Uint512.zero()
    }
    const quotient = abs(dividend) / abs(divisor)
    return Uint512.fromBigInt(dividend < 0n !== divisor < 0n ? -quotient : quotient)
  }

  public smod(other: Uint512): Uint512 {
    const dividend = this.toSignedBigInt()
    const divisor = other.toSignedBigInt()
    if (divisor === 0n) {
      return Uint512.zero()
    }
    const remainder = abs(dividend) % abs(divisor)
    return Uint512.fromBigInt(dividend < 0n ? -remainder : remainder)
  }

  public addmod(addend: Uint512, modulo: Uint512): Uint512 {
    return modulo.isZero()
      ? Uint512.zero()
      : Uint512.fromBigInt((this.value + addend.value) % modulo.value)
  }

  public mulmod(multiplier: Uint512, modulo: Uint512): Uint512 {
    return modulo.isZero()
      ? Uint512.zero()
      : Uint512.fromBigInt((this.value * multiplier.value) % modulo.value)
  }

  public exp(exponent: Uint512): Uint512 {
    return new Uint512(modularPow(this.value, exponent.value, WORD_MOD))
  }

  public lt(other: Uint512): Uint512 {
    return this.value < other.value ? Uint512.one() : Uint512.zero()
  }

  public gt(other: Uint512): Uint512 {
    return this.value > other.value ? Uint512.one() : Uint512.zero()
  }

  public slt(other: Uint512): Uint512 {
    return this.toSignedBigInt() < other.toSignedBigInt() ? Uint512.one() : Uint512.zero()
  }

  public sgt(other: Uint512): Uint512 {
    return this.toSignedBigInt() > other.toSignedBigInt() ? Uint512.one() : Uint512.zero()
  }

  public eq(other: Uint512): Uint512 {
    return this.value === other.value ? Uint512.one() : Uint512.zero()
  }

  public byte(index: Uint512): Uint512 {
    if (index.value >= BigInt(WORD_BYTES)) {
      return Uint512.zero()
    }
    return Uint512.fromBigInt(BigInt(this.toBytes64()[Number(index.value)]))
  }

  public signExtend(byteIndex: Uint512): Uint512 {
    if (byteIndex.value >= BigInt(WORD_BYTES)) {
      return this
    }
    const bitIndex = (byteIndex.value + 1n) * 8n - 1n
    const signBit = 1n << bitIndex
    const mask = signBit - 1n
    return (this.value & signBit) !== 0n
      ? new Uint512(this.value | (WORD_MAX ^ mask))
      : new Uint512(this.value & mask)
  }

  public and(other: Uint512): Uint512 {
    return new Uint512(this.value & other.value)
  }

  public or(other: Uint512): Uint512 {
    return new Uint512(this.value | other.value)
  }

  public xor(other: Uint512): Uint512 {
    return new Uint512(this.value ^ other.value)
  }

  public not(): Uint512 {
    return new Uint512(WORD_MAX ^ this.value)
  }

  public shl(bits: Uint512): Uint512 {
    if (bits.value >= WORD_BITS) {
      return Uint512.zero()
    }
    return new Uint512(this.value << bits.value)
  }

  public shr(bits: Uint512): Uint512 {
    if (bits.value >= WORD_BITS) {
      return Uint512.zero()
    }
    return new Uint512(this.value >> bits.value)
  }

  public sar(bits: Uint512): Uint512 {
    const signed = this.toSignedBigInt()
    if (bits.value >= WORD_BITS) {
      return signed < 0n ? new Uint512(WORD_MAX) : Uint512.zero()
    }
    return new Uint512(signed >> bits.value)
  }

  private toSignedBigInt(): bigint {
    return this.value >= SIGN_BIT ? this.value - WORD_MOD : this.value
  }
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value
}

function modularPow(base: bigint, exponent: bigint, modulo: bigint): bigint {
  if (modulo === 1n) {
    return 0n
  }
  let result = 1n
  let currentBase = base % modulo
  let currentExponent = exponent
  while (currentExponent > 0n) {
    if ((currentExponent & 1n) === 1n) {
      result = (result * currentBase) % modulo
    }
    currentExponent >>= 1n
    currentBase = (currentBase * currentBase) % modulo
  }
  return result
}

function moduloWord(value: bigint): bigint {
  const modded = value % WORD_MOD
  return modded >= 0n ? modded : modded + WORD_MOD
}

function bigintToBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length)
  let current = value
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(current & 0xffn)
    current >>= 8n
  }
  return out
}
