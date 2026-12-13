import { keccak_512 } from '@noble/hashes/sha3.js'
import { RLP } from '@theqrl/rlp'
import {
  QRLJSErrorWithoutCode,
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToHex,
  concatBytes,
  qrl,
} from '@theqrl/util'

import {
  type AccessList,
  accessListFromBytes,
  accessListToBytes,
  copyAccessList,
} from './access.ts'
import {
  DESCRIPTOR_BYTES,
  DYNAMIC_FEE_TX_TYPE,
  EXTENDED_SEED_BYTES,
  MLDSA87_PUBLIC_KEY_BYTES,
  MLDSA87_SIGNATURE_BYTES,
  SEED_BYTES,
} from './constants.ts'
import { ZondSigner, signTx } from './signer.ts'
import { signingError } from './signing.ts'
import { MLDSA87Wallet } from './wallet.ts'

import type { Input } from '@theqrl/rlp'
import type { AuthValues, Signer } from './signing.ts'
import type { DynamicFeeTxData, DynamicFeeTxOptions, NormalizedDynamicFeeTxData } from './types.ts'
import type { SignOptions, Wallet } from './wallet.ts'

const MAX_UINT64 = (1n << 64n) - 1n

type DynamicFeeTxRaw = [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  [Uint8Array, Uint8Array[]][],
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
]

type DynamicFeeTxSigningRaw = [
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  Uint8Array,
  [Uint8Array, Uint8Array[]][],
  Uint8Array,
  Uint8Array,
]

export class DynamicFeeTransaction {
  public readonly type = DYNAMIC_FEE_TX_TYPE

  public readonly chainId: bigint
  public readonly nonce: bigint
  public readonly gasTipCap: bigint
  public readonly gasFeeCap: bigint
  public readonly gasLimit: bigint
  public readonly to?: qrl.Address
  public readonly value: bigint
  public readonly data: Uint8Array
  public readonly accessList: AccessList
  public readonly descriptor: Uint8Array
  public readonly extraParams: Uint8Array
  public readonly signature: Uint8Array
  public readonly publicKey: Uint8Array

  /**
   * Makes a transaction of its fields as go-qrl does: the signature and the
   * public key are of the lengths of ML-DSA-87, and of zeros where there is
   * none, so a transaction that is not signed has the hash go-qrl has for it.
   */
  public constructor(data: DynamicFeeTxData, options: DynamicFeeTxOptions = {}) {
    const normalized = normalizeTxData(data, options.decoded === true)

    this.chainId = normalized.chainId
    this.nonce = normalized.nonce
    this.gasTipCap = normalized.gasTipCap
    this.gasFeeCap = normalized.gasFeeCap
    this.gasLimit = normalized.gasLimit
    this.to = normalized.to
    this.value = normalized.value
    this.data = normalized.data
    this.accessList = normalized.accessList
    this.descriptor = normalized.descriptor
    this.extraParams = normalized.extraParams
    this.signature = normalized.signature
    this.publicKey = normalized.publicKey

    Object.freeze(this)
  }

  public isContractCreation(): boolean {
    return this.to === undefined
  }

  public gasPrice(): bigint {
    return this.gasFeeCap
  }

  public cost(): bigint {
    return this.gasPrice() * this.gasLimit + this.value
  }

  public raw(): DynamicFeeTxRaw {
    return [
      bigIntToUnpaddedBytes(this.chainId),
      bigIntToUnpaddedBytes(this.nonce),
      bigIntToUnpaddedBytes(this.gasTipCap),
      bigIntToUnpaddedBytes(this.gasFeeCap),
      bigIntToUnpaddedBytes(this.gasLimit),
      this.to?.toBytes() ?? new Uint8Array(0),
      bigIntToUnpaddedBytes(this.value),
      new Uint8Array(this.data),
      accessListToBytes(this.accessList),
      new Uint8Array(this.descriptor),
      new Uint8Array(this.extraParams),
      new Uint8Array(this.signature),
      new Uint8Array(this.publicKey),
    ]
  }

  public signingRaw(): DynamicFeeTxSigningRaw {
    return [
      bigIntToUnpaddedBytes(this.chainId),
      bigIntToUnpaddedBytes(this.nonce),
      bigIntToUnpaddedBytes(this.gasTipCap),
      bigIntToUnpaddedBytes(this.gasFeeCap),
      bigIntToUnpaddedBytes(this.gasLimit),
      this.to?.toBytes() ?? new Uint8Array(0),
      bigIntToUnpaddedBytes(this.value),
      new Uint8Array(this.data),
      accessListToBytes(this.accessList),
      new Uint8Array(this.descriptor),
      new Uint8Array(this.extraParams),
    ]
  }

  public getMessageToSign(): Uint8Array {
    return prefixedRlpHash(this.type, this.signingRaw())
  }

  public hash(): Uint8Array {
    return prefixedRlpHash(this.type, this.raw())
  }

  public serialize(): Uint8Array {
    return concatBytes(new Uint8Array([this.type]), RLP.encode(this.raw() as Input))
  }

  /**
   * Signs the transaction with the keys of a seed, as go-qrl signs it.
   *
   * The signed transaction is a new one, and this one is as it was:
   * ```ts
   * const signedTx = tx.sign(seed)
   * ```
   *
   * The seed is that of a wallet, of 48 bytes, or the one go-qrl keeps for
   * an account, of 51: a descriptor, and the seed after it. A wallet can be
   * given in its place. The transaction is signed for the chain it names,
   * and takes the descriptor and the public key of the wallet. Two
   * signatures of one transaction differ, as those of go-qrl do, unless a
   * deterministic one is asked for.
   */
  public sign(seed: Uint8Array | Wallet, options: SignOptions = {}): DynamicFeeTransaction {
    // A wallet that is made here of a seed is done away with here.
    const made = seed instanceof Uint8Array ? walletOfSeed(seed) : undefined
    const wallet = made ?? (seed as Wallet)
    if (typeof wallet?.sign !== 'function') {
      throw signingError(
        'INVALID_SEED',
        'QRL transaction is signed with a seed, as bytes, or with a wallet',
      )
    }
    try {
      return signTx(this, new ZondSigner(this.chainId), wallet, options)
    } finally {
      made?.zeroize()
    }
  }

  /**
   * The transaction with a signature that was made for it, as go-qrl's
   * WithAuthValues gives it: of the chain of the signer, with the signature,
   * the public key, the descriptor and the extra parameters it is given. A
   * transaction that names no chain takes that of the signer. One of another
   * chain is refused, and so are a signature, a public key and a descriptor
   * that are not of their lengths. Whether the signature is one of the key
   * over the transaction is not looked at here: the signer says it, of the
   * sender.
   */
  public withAuthValues(signer: Pick<Signer, 'chainId'>, auth: AuthValues): DynamicFeeTransaction {
    if (this.chainId !== 0n && this.chainId !== signer.chainId) {
      throw signingError(
        'INVALID_CHAIN_ID',
        `QRL transaction is of chain ${this.chainId}, the signer of chain ${signer.chainId}`,
      )
    }
    ofLength('INVALID_SIGNATURE', 'signature', auth.signature, MLDSA87_SIGNATURE_BYTES)
    ofLength('INVALID_PUBLIC_KEY_SIZE', 'public key', auth.publicKey, MLDSA87_PUBLIC_KEY_BYTES)
    ofLength('INVALID_DESCRIPTOR', 'descriptor', auth.descriptor, DESCRIPTOR_BYTES)
    return new DynamicFeeTransaction({
      chainId: signer.chainId,
      nonce: this.nonce,
      gasTipCap: this.gasTipCap,
      gasFeeCap: this.gasFeeCap,
      gasLimit: this.gasLimit,
      to: this.to,
      value: this.value,
      data: this.data,
      accessList: this.accessList,
      descriptor: auth.descriptor,
      extraParams: auth.extraParams,
      signature: auth.signature,
      publicKey: auth.publicKey,
    })
  }

  /** The transaction under the names go-qrl gives its fields in JSON. */
  public toJSON() {
    return {
      type: `0x${this.type.toString(16)}`,
      chainId: `0x${this.chainId.toString(16)}`,
      nonce: `0x${this.nonce.toString(16)}`,
      to: this.to?.toString(),
      gas: `0x${this.gasLimit.toString(16)}`,
      maxPriorityFeePerGas: `0x${this.gasTipCap.toString(16)}`,
      maxFeePerGas: `0x${this.gasFeeCap.toString(16)}`,
      value: `0x${this.value.toString(16)}`,
      input: bytesToHex(this.data),
      accessList: this.accessList.map((tuple) => ({
        address: tuple.address.toString(),
        storageKeys: tuple.storageKeys.map((key) => bytesToHex(key)),
      })),
      descriptor: bytesToHex(this.descriptor),
      extraParams: bytesToHex(this.extraParams),
      signature: bytesToHex(this.signature),
      publicKey: bytesToHex(this.publicKey),
      hash: bytesToHex(this.hash()),
    }
  }

  public static fromSerialized(serialized: Uint8Array): DynamicFeeTransaction {
    if (serialized[0] !== DYNAMIC_FEE_TX_TYPE) {
      throw QRLJSErrorWithoutCode(`Invalid QRL transaction type=${serialized[0] ?? 'undefined'}`)
    }
    const decoded = RLP.decode(serialized.subarray(1))
    if (!Array.isArray(decoded) || decoded.length !== 13) {
      throw QRLJSErrorWithoutCode('Invalid QRL dynamic fee transaction payload')
    }

    const [
      chainId,
      nonce,
      gasTipCap,
      gasFeeCap,
      gasLimit,
      to,
      value,
      data,
      accessList,
      descriptor,
      extraParams,
      signature,
      publicKey,
    ] = decoded

    for (const field of [
      chainId,
      nonce,
      gasTipCap,
      gasFeeCap,
      gasLimit,
      to,
      value,
      data,
      descriptor,
      extraParams,
      signature,
      publicKey,
    ]) {
      if (!(field instanceof Uint8Array)) {
        throw QRLJSErrorWithoutCode('Invalid QRL dynamic fee transaction scalar field')
      }
    }
    if (!Array.isArray(accessList)) {
      throw QRLJSErrorWithoutCode('Invalid QRL dynamic fee transaction access list')
    }

    const toBytes = asBytes(to)
    // A transaction that is decoded keeps the signature and the public key it
    // came with, of whatever length: go-qrl refuses it later, for its sender.
    return new DynamicFeeTransaction(
      {
        chainId: asInteger('chainId', chainId),
        nonce: asInteger('nonce', nonce),
        gasTipCap: asInteger('gasTipCap', gasTipCap),
        gasFeeCap: asInteger('gasFeeCap', gasFeeCap),
        gasLimit: asInteger('gasLimit', gasLimit),
        to: toBytes.length === 0 ? undefined : qrl.Address.fromBytes(toBytes),
        value: asInteger('value', value),
        data: asBytes(data),
        accessList: accessListFromBytes(accessList),
        descriptor: asBytes(descriptor),
        extraParams: asBytes(extraParams),
        signature: asBytes(signature),
        publicKey: asBytes(publicKey),
      },
      { decoded: true },
    )
  }
}

function normalizeTxData(data: DynamicFeeTxData, decoded: boolean): NormalizedDynamicFeeTxData {
  const chainId = validateNonNegativeBigint('chainId', data.chainId)
  const nonce = validateUint64('nonce', data.nonce)
  const gasTipCap = validateNonNegativeBigint('gasTipCap', data.gasTipCap)
  const gasFeeCap = validateNonNegativeBigint('gasFeeCap', data.gasFeeCap)
  const gasLimit = validateUint64('gasLimit', data.gasLimit)
  const value = validateNonNegativeBigint('value', data.value ?? 0n)

  const descriptor = copyBytes(data.descriptor ?? new Uint8Array(DESCRIPTOR_BYTES))
  if (descriptor.length !== DESCRIPTOR_BYTES) {
    throw QRLJSErrorWithoutCode(`Invalid QRL descriptor length=${descriptor.length}`)
  }

  return {
    chainId,
    nonce,
    gasTipCap,
    gasFeeCap,
    gasLimit,
    to: normalizeTo(data.to),
    value,
    data: copyBytes(data.data ?? new Uint8Array(0)),
    accessList: copyAccessList(data.accessList ?? []),
    descriptor,
    extraParams: copyBytes(data.extraParams ?? new Uint8Array(0)),
    signature: authBytes(data.signature, MLDSA87_SIGNATURE_BYTES, decoded),
    publicKey: authBytes(data.publicKey, MLDSA87_PUBLIC_KEY_BYTES, decoded),
  }
}

// go-qrl makes a transaction with a signature and a public key of the lengths
// of ML-DSA-87: what it is given is cut to them, or filled with zeros.
function authBytes(bytes: Uint8Array | undefined, length: number, decoded: boolean): Uint8Array {
  const given = copyBytes(bytes ?? new Uint8Array(0))
  if (decoded || given.length === length) {
    return given
  }
  const sized = new Uint8Array(length)
  sized.set(given.subarray(0, length))
  return sized
}

// The wallet of a seed, or of the seed go-qrl keeps for an account: a
// descriptor, and the seed after it.
function walletOfSeed(seed: Uint8Array): MLDSA87Wallet {
  if (seed.length === SEED_BYTES) {
    return MLDSA87Wallet.fromSeed(seed)
  }
  if (seed.length === EXTENDED_SEED_BYTES) {
    return MLDSA87Wallet.fromExtendedSeed(seed)
  }
  throw signingError(
    'INVALID_SEED',
    `QRL seed has ${seed.length} bytes, not ${SEED_BYTES}, or ${EXTENDED_SEED_BYTES} with its descriptor`,
  )
}

function ofLength(code: string, name: string, bytes: Uint8Array, length: number): void {
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    const has = bytes instanceof Uint8Array ? bytes.length : 'no'
    throw signingError(code, `QRL ${name} has ${has} bytes, not ${length}`)
  }
}

function normalizeTo(to?: qrl.Address | Uint8Array | string): qrl.Address | undefined {
  if (to === undefined) {
    return undefined
  }
  if (to instanceof qrl.Address) {
    return qrl.Address.fromBytes(to.toBytes())
  }
  if (to instanceof Uint8Array) {
    if (to.length === 0) {
      return undefined
    }
    return qrl.Address.fromBytes(to)
  }
  if (typeof to === 'string') {
    return qrl.Address.fromString(to)
  }
  throw QRLJSErrorWithoutCode('Invalid QRL transaction to field')
}

// The nonce and the gas limit are 64-bit numbers in go-qrl.
function validateUint64(name: string, value: bigint | number): bigint {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw QRLJSErrorWithoutCode(`QRL ${name} must be a safe integer`)
  }
  const validated = validateNonNegativeBigint(
    name,
    typeof value === 'number' ? BigInt(value) : value,
  )
  if (validated > MAX_UINT64) {
    throw QRLJSErrorWithoutCode(`QRL ${name} does not fit in 64 bits`)
  }
  return validated
}

function validateNonNegativeBigint(name: string, value: bigint): bigint {
  if (typeof value !== 'bigint') {
    throw QRLJSErrorWithoutCode(`QRL ${name} must be a bigint`)
  }
  if (value < 0n) {
    throw QRLJSErrorWithoutCode(`QRL ${name} cannot be negative`)
  }
  return value
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  if (!(bytes instanceof Uint8Array)) {
    throw QRLJSErrorWithoutCode('QRL transaction byte fields must be Uint8Array')
  }
  return new Uint8Array(bytes)
}

function asBytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw QRLJSErrorWithoutCode('Invalid QRL dynamic fee transaction scalar field')
  }
  return value
}

// go-qrl takes an integer in its shortest form only: without leading zero bytes.
function asInteger(name: string, value: unknown): bigint {
  const bytes = asBytes(value)
  if (bytes[0] === 0) {
    throw QRLJSErrorWithoutCode(`QRL ${name} has leading zero bytes`)
  }
  return bytesToBigInt(bytes)
}

// go-qrl hashes a transaction, and the fields its signature covers, with Keccak-512.
function prefixedRlpHash(prefix: number, value: Input): Uint8Array {
  return keccak_512(concatBytes(new Uint8Array([prefix]), RLP.encode(value)))
}
