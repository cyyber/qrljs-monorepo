import { keccak_512 } from '@noble/hashes/sha3.js'
import { cryptoSignVerify } from '@theqrl/mldsa87'
import { RLP } from '@theqrl/rlp'
import { bigIntToUnpaddedBytes, concatBytes, type qrl } from '@theqrl/util'

import { MLDSA87_SIGNATURE_BYTES, MLDSA87_WALLET_TYPE } from './constants.ts'
import { type Signer, SigningError, signingError } from './signing.ts'
import {
  type SignOptions,
  type Wallet,
  addressFromPublicKey,
  isValidDescriptor,
  signingContext,
  validatePublicKey,
} from './wallet.ts'

import type { Input } from '@theqrl/rlp'
import type { DynamicFeeTransaction } from './dynamicFee.ts'

/**
 * The ZondSigner of go-qrl, for the transactions of one chain: it gives the hash
 * a transaction is signed by, and the sender of a transaction that is signed.
 */
export class ZondSigner implements Signer {
  public readonly chainId: bigint

  public constructor(chainId: bigint) {
    if (typeof chainId !== 'bigint' || chainId < 0n) {
      throw signingError('INVALID_CHAIN_ID', 'QRL chain id of a signer is a bigint, not below 0')
    }
    this.chainId = chainId
    Object.freeze(this)
  }

  /**
   * The hash a wallet signs: of the chain of the signer, the fields of the
   * transaction, a descriptor and extra parameters. It does not cover the
   * signature and the public key, and is not the hash of the transaction.
   */
  public hash(
    tx: DynamicFeeTransaction,
    descriptor: Uint8Array,
    extraParams: Uint8Array,
  ): Uint8Array {
    const fields: Input[] = tx.signingRaw()
    fields[0] = bigIntToUnpaddedBytes(this.chainId)
    fields[9] = descriptor
    fields[10] = extraParams
    return keccak_512(concatBytes(new Uint8Array([tx.type]), RLP.encode(fields)))
  }

  /**
   * The sender of a transaction: the address of the public key it carries,
   * if its signature is one of that key over the transaction. The checks are
   * those of go-qrl, in its order, and a transaction that fails one is
   * refused with a SigningError.
   */
  public sender(tx: DynamicFeeTransaction): qrl.Address {
    if (tx.chainId !== this.chainId) {
      throw signingError(
        'INVALID_CHAIN_ID',
        `QRL transaction is of chain ${tx.chainId}, the signer of chain ${this.chainId}`,
      )
    }
    // The extra parameters are kept for later use, and have to be empty.
    if (tx.extraParams.length !== 0) {
      throw signingError(
        'EXTRA_PARAMS_NOT_SUPPORTED',
        'QRL transaction has extra parameters, which are not supported',
      )
    }
    if (tx.descriptor[0] !== MLDSA87_WALLET_TYPE) {
      throw signingError(
        'UNSUPPORTED_WALLET_TYPE',
        `QRL wallet type ${tx.descriptor[0]} of the descriptor is not supported`,
      )
    }
    if (tx.signature.length !== MLDSA87_SIGNATURE_BYTES) {
      throw signingError(
        'INVALID_SIGNATURE',
        `QRL signature has ${tx.signature.length} bytes, not ${MLDSA87_SIGNATURE_BYTES}`,
      )
    }
    validatePublicKey(tx.publicKey)
    if (!isValidDescriptor(tx.descriptor)) {
      throw signingError('INVALID_DESCRIPTOR', 'QRL descriptor is not one of ML-DSA-87')
    }

    const digest = this.hash(tx, tx.descriptor, tx.extraParams)
    const context = signingContext(tx.descriptor)
    if (!cryptoSignVerify(tx.signature, digest, tx.publicKey, context)) {
      throw signingError(
        'INVALID_SIGNATURE',
        'QRL signature is not one of the public key over the transaction',
      )
    }
    return addressFromPublicKey(tx.publicKey, tx.descriptor)
  }

  /** Whether a transaction is signed, by the key it carries, for the chain of the signer. */
  public verify(tx: DynamicFeeTransaction): boolean {
    try {
      this.sender(tx)
      return true
    } catch (error) {
      if (error instanceof SigningError) {
        return false
      }
      throw error
    }
  }
}

export function createZondSigner(chainId: bigint): ZondSigner {
  return new ZondSigner(chainId)
}

/**
 * Signs a transaction with a wallet as go-qrl does, and gives the signed
 * transaction: with the chain of the signer, the descriptor and the public
 * key of the wallet, and no extra parameters. A transaction that names no
 * chain is signed for that of the signer, one of another chain is refused.
 */
export function signTx(
  tx: DynamicFeeTransaction,
  signer: Signer,
  wallet: Wallet,
  options: SignOptions = {},
): DynamicFeeTransaction {
  if (tx.chainId !== 0n && tx.chainId !== signer.chainId) {
    throw signingError(
      'INVALID_CHAIN_ID',
      `QRL transaction is of chain ${tx.chainId}, the signer of chain ${signer.chainId}`,
    )
  }
  const extraParams = new Uint8Array(0)
  const signature = wallet.sign(signer.hash(tx, wallet.descriptor, extraParams), options)
  return tx.withAuthValues(signer, {
    signature,
    publicKey: wallet.publicKey,
    descriptor: wallet.descriptor,
    extraParams,
  })
}
