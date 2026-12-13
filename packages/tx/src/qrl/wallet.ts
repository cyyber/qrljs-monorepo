import { sha256 } from '@noble/hashes/sha2.js'
import { shake256 } from '@noble/hashes/sha3.js'
import { randomBytes } from '@noble/hashes/utils.js'
import {
  CryptoSecretKeyBytes,
  cryptoSignKeypair,
  cryptoSignSignature,
  validatePublicKey,
} from '@theqrl/mldsa87'
import { concatBytes, qrl } from '@theqrl/util'

import {
  QRL_DESCRIPTOR_BYTES,
  QRL_EXTENDED_SEED_BYTES,
  QRL_MLDSA87_PUBLIC_KEY_BYTES,
  QRL_MLDSA87_SIGNATURE_BYTES,
  QRL_MLDSA87_WALLET_TYPE,
  QRL_SEED_BYTES,
  QRL_SIGNING_DIGEST_BYTES,
} from './constants.ts'
import { qrlBytesToMnemonic, qrlMnemonicToBytes } from './mnemonic.ts'
import { qrlSigningError } from './signing.ts'

// The context of every signature of a wallet: "ZOND", a version, and the
// descriptor of the wallet.
const SIGNING_CONTEXT_PREFIX = new Uint8Array([0x5a, 0x4f, 0x4e, 0x44, 0x01])

/** How a wallet is asked to sign. */
export interface QRLSignOptions {
  /**
   * The signature is the same each time for one digest, as that of go-qrl's
   * SignDeterministic is. Otherwise it differs each time, as go-qrl signs.
   */
  deterministic?: boolean
}

/** What signs a transaction: the keys of an account. */
export interface QRLWallet {
  /** The type of the wallet, and two bytes that are 0. */
  readonly descriptor: Uint8Array
  readonly publicKey: Uint8Array
  getAddress(): qrl.QRLAddress
  /** Signs a digest of 64 bytes. */
  sign(digest: Uint8Array, options?: QRLSignOptions): Uint8Array
}

/** Whether a descriptor is one of a wallet of ML-DSA-87 keys, the only kind go-qrl has. */
export function isValidQRLDescriptor(descriptor: Uint8Array): boolean {
  return (
    descriptor.length === QRL_DESCRIPTOR_BYTES &&
    descriptor[0] === QRL_MLDSA87_WALLET_TYPE &&
    descriptor[1] === 0 &&
    descriptor[2] === 0
  )
}

/** The context go-qrl signs and verifies with, for the wallets of a descriptor. */
export function qrlSigningContext(descriptor: Uint8Array): Uint8Array {
  return concatBytes(SIGNING_CONTEXT_PREFIX, descriptor)
}

/**
 * The public key of ML-DSA-87 that go-qrl takes: of the length of one, and
 * not a weak one, under which anyone can make a signature that verifies.
 */
export function validateQRLPublicKey(publicKey: Uint8Array): void {
  if (publicKey.length !== QRL_MLDSA87_PUBLIC_KEY_BYTES) {
    throw qrlSigningError(
      'INVALID_PUBLIC_KEY_SIZE',
      `QRL public key has ${publicKey.length} bytes, not ${QRL_MLDSA87_PUBLIC_KEY_BYTES}`,
    )
  }
  if (!validatePublicKey(publicKey).ok) {
    throw qrlSigningError('WEAK_PUBLIC_KEY', 'QRL public key is weak')
  }
}

/**
 * The address of a public key, as go-qrl derives it: the first 64 bytes of
 * SHAKE-256 of the descriptor and the key.
 */
export function qrlAddressFromPublicKey(
  publicKey: Uint8Array,
  descriptor: Uint8Array,
): qrl.QRLAddress {
  if (!isValidQRLDescriptor(descriptor)) {
    throw qrlSigningError('INVALID_DESCRIPTOR', 'QRL descriptor is not one of ML-DSA-87')
  }
  validateQRLPublicKey(publicKey)
  return qrl.QRLAddress.fromBytes(
    shake256(concatBytes(descriptor, publicKey), { dkLen: qrl.QRL_ADDRESS_BYTES }),
  )
}

/** A wallet of ML-DSA-87 keys, made of a seed as go-qrl makes it. */
export class QRLMLDSA87Wallet implements QRLWallet {
  public readonly descriptor: Uint8Array
  public readonly publicKey: Uint8Array

  private readonly seed: Uint8Array
  private readonly secretKey: Uint8Array
  private zeroized = false

  private constructor(seed: Uint8Array) {
    if (!(seed instanceof Uint8Array) || seed.length !== QRL_SEED_BYTES) {
      throw qrlSigningError('INVALID_SEED', `QRL seed is not of ${QRL_SEED_BYTES} bytes`)
    }
    this.seed = new Uint8Array(seed)
    this.descriptor = new Uint8Array([QRL_MLDSA87_WALLET_TYPE, 0, 0])
    this.publicKey = new Uint8Array(QRL_MLDSA87_PUBLIC_KEY_BYTES)
    this.secretKey = new Uint8Array(CryptoSecretKeyBytes)
    // The keys are made of the SHA-256 hash of the seed.
    const keySeed = sha256(this.seed)
    cryptoSignKeypair(keySeed, this.publicKey, this.secretKey)
    keySeed.fill(0)
  }

  /**
   * A new wallet, as go-qrl generates one: of a seed of 48 random bytes.
   * The seed is the only way back to its keys, and getExtendedSeed gives it.
   */
  public static generate(): QRLMLDSA87Wallet {
    const seed = randomBytes(QRL_SEED_BYTES)
    try {
      return new QRLMLDSA87Wallet(seed)
    } finally {
      seed.fill(0)
    }
  }

  /** The wallet of a seed of 48 bytes. */
  public static fromSeed(seed: Uint8Array): QRLMLDSA87Wallet {
    return new QRLMLDSA87Wallet(seed)
  }

  /** The wallet of an extended seed: a descriptor, and the seed after it. */
  public static fromExtendedSeed(extendedSeed: Uint8Array): QRLMLDSA87Wallet {
    if (!(extendedSeed instanceof Uint8Array) || extendedSeed.length !== QRL_EXTENDED_SEED_BYTES) {
      throw qrlSigningError(
        'INVALID_SEED',
        `QRL extended seed is not of ${QRL_EXTENDED_SEED_BYTES} bytes`,
      )
    }
    if (!isValidQRLDescriptor(extendedSeed.subarray(0, QRL_DESCRIPTOR_BYTES))) {
      throw qrlSigningError('INVALID_DESCRIPTOR', 'QRL descriptor is not one of ML-DSA-87')
    }
    return new QRLMLDSA87Wallet(extendedSeed.subarray(QRL_DESCRIPTOR_BYTES))
  }

  /**
   * The wallet of a mnemonic of go-qrl: the words of an extended seed, 34 of
   * them. They are read as go-qrl reads them: as they are in its list, with
   * one space between two.
   */
  public static fromMnemonic(mnemonic: string): QRLMLDSA87Wallet {
    const extendedSeed = qrlMnemonicToBytes(mnemonic)
    try {
      return QRLMLDSA87Wallet.fromExtendedSeed(extendedSeed)
    } finally {
      extendedSeed.fill(0)
    }
  }

  public getAddress(): qrl.QRLAddress {
    return qrl.QRLAddress.fromBytes(
      shake256(concatBytes(this.descriptor, this.publicKey), { dkLen: qrl.QRL_ADDRESS_BYTES }),
    )
  }

  /** The descriptor and the seed after it. Whoever has it has the keys. */
  public getExtendedSeed(): Uint8Array {
    this.usable()
    return concatBytes(this.descriptor, this.seed)
  }

  /**
   * The extended seed as the words go-qrl writes it in: 34 of them. Whoever
   * has them has the keys.
   */
  public getMnemonic(): string {
    const extendedSeed = this.getExtendedSeed()
    try {
      return qrlBytesToMnemonic(extendedSeed)
    } finally {
      extendedSeed.fill(0)
    }
  }

  /**
   * Signs a digest of 64 bytes. Two signatures of one digest differ, as
   * those of go-qrl do, unless the signature is asked to be deterministic.
   */
  public sign(digest: Uint8Array, options: QRLSignOptions = {}): Uint8Array {
    this.usable()
    if (!(digest instanceof Uint8Array) || digest.length !== QRL_SIGNING_DIGEST_BYTES) {
      throw qrlSigningError(
        'INVALID_DIGEST',
        `QRL wallet signs a digest of ${QRL_SIGNING_DIGEST_BYTES} bytes`,
      )
    }
    const signature = new Uint8Array(QRL_MLDSA87_SIGNATURE_BYTES)
    cryptoSignSignature(
      signature,
      digest,
      this.secretKey,
      options.deterministic !== true,
      qrlSigningContext(this.descriptor),
    )
    return signature
  }

  /** Overwrites the seed and the secret key. The wallet signs nothing after it. */
  public zeroize(): void {
    this.seed.fill(0)
    this.secretKey.fill(0)
    this.zeroized = true
  }

  private usable(): void {
    if (this.zeroized) {
      throw qrlSigningError('WALLET_ZEROIZED', 'QRL wallet has no keys any more')
    }
  }
}
