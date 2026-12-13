import { keccak_512 } from '@noble/hashes/sha3.js'
import { cryptoSignVerify } from '@theqrl/mldsa87'
import { RLP } from '@theqrl/rlp'
import { bigIntToUnpaddedBytes, concatBytes, type qrl } from '@theqrl/util'

import {
  QRL_MLDSA87_PUBLIC_KEY_BYTES,
  QRL_MLDSA87_SIGNATURE_BYTES,
  QRL_MLDSA87_WALLET_TYPE,
} from './constants.ts'
import { QRLDynamicFeeTransaction } from './dynamicFee.ts'
import { type QRLSigner, QRLSigningError, qrlSigningError } from './signing.ts'
import {
  type QRLWallet,
  isValidQRLDescriptor,
  qrlAddressFromPublicKey,
  qrlSigningContext,
  validateQRLPublicKey,
} from './wallet.ts'

import type { Input } from '@theqrl/rlp'

/**
 * The signer of go-qrl, for the transactions of one chain: it gives the hash
 * a transaction is signed by, and the sender of a transaction that is signed.
 */
export class QRLTxSigner implements QRLSigner {
  public readonly chainId: bigint

  public constructor(chainId: bigint) {
    if (typeof chainId !== 'bigint' || chainId < 0n) {
      throw qrlSigningError('INVALID_CHAIN_ID', 'QRL chain id of a signer is a bigint, not below 0')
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
    tx: QRLDynamicFeeTransaction,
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
   * refused with a QRLSigningError.
   */
  public sender(tx: QRLDynamicFeeTransaction): qrl.QRLAddress {
    if (tx.chainId !== this.chainId) {
      throw qrlSigningError(
        'INVALID_CHAIN_ID',
        `QRL transaction is of chain ${tx.chainId}, the signer of chain ${this.chainId}`,
      )
    }
    // The extra parameters are kept for later use, and have to be empty.
    if (tx.extraParams.length !== 0) {
      throw qrlSigningError(
        'EXTRA_PARAMS_NOT_SUPPORTED',
        'QRL transaction has extra parameters, which are not supported',
      )
    }
    if (tx.descriptor[0] !== QRL_MLDSA87_WALLET_TYPE) {
      throw qrlSigningError(
        'UNSUPPORTED_WALLET_TYPE',
        `QRL wallet type ${tx.descriptor[0]} of the descriptor is not supported`,
      )
    }
    if (tx.signature.length !== QRL_MLDSA87_SIGNATURE_BYTES) {
      throw qrlSigningError(
        'INVALID_SIGNATURE',
        `QRL signature has ${tx.signature.length} bytes, not ${QRL_MLDSA87_SIGNATURE_BYTES}`,
      )
    }
    validateQRLPublicKey(tx.publicKey)
    if (!isValidQRLDescriptor(tx.descriptor)) {
      throw qrlSigningError('INVALID_DESCRIPTOR', 'QRL descriptor is not one of ML-DSA-87')
    }

    const digest = this.hash(tx, tx.descriptor, tx.extraParams)
    const context = qrlSigningContext(tx.descriptor)
    if (!cryptoSignVerify(tx.signature, digest, tx.publicKey, context)) {
      throw qrlSigningError(
        'INVALID_SIGNATURE',
        'QRL signature is not one of the public key over the transaction',
      )
    }
    return qrlAddressFromPublicKey(tx.publicKey, tx.descriptor)
  }

  /** Whether a transaction is signed, by the key it carries, for the chain of the signer. */
  public verify(tx: QRLDynamicFeeTransaction): boolean {
    try {
      this.sender(tx)
      return true
    } catch (error) {
      if (error instanceof QRLSigningError) {
        return false
      }
      throw error
    }
  }
}

export function createQRLTxSigner(chainId: bigint): QRLTxSigner {
  return new QRLTxSigner(chainId)
}

/**
 * Signs a transaction with a wallet as go-qrl does, and gives the signed
 * transaction: with the chain of the signer, the descriptor and the public
 * key of the wallet, and no extra parameters. A transaction that names no
 * chain is signed for that of the signer, one of another chain is refused.
 */
export function signQRLTx(
  tx: QRLDynamicFeeTransaction,
  signer: QRLSigner,
  wallet: QRLWallet,
): QRLDynamicFeeTransaction {
  if (tx.chainId !== 0n && tx.chainId !== signer.chainId) {
    throw qrlSigningError(
      'INVALID_CHAIN_ID',
      `QRL transaction is of chain ${tx.chainId}, the signer of chain ${signer.chainId}`,
    )
  }
  const extraParams = new Uint8Array(0)
  const signature = wallet.sign(signer.hash(tx, wallet.descriptor, extraParams))
  if (signature.length !== QRL_MLDSA87_SIGNATURE_BYTES) {
    throw qrlSigningError(
      'INVALID_SIGNATURE',
      `QRL signature has ${signature.length} bytes, not ${QRL_MLDSA87_SIGNATURE_BYTES}`,
    )
  }
  if (wallet.publicKey.length !== QRL_MLDSA87_PUBLIC_KEY_BYTES) {
    throw qrlSigningError(
      'INVALID_PUBLIC_KEY_SIZE',
      `QRL public key has ${wallet.publicKey.length} bytes, not ${QRL_MLDSA87_PUBLIC_KEY_BYTES}`,
    )
  }
  return new QRLDynamicFeeTransaction({
    chainId: signer.chainId,
    nonce: tx.nonce,
    gasTipCap: tx.gasTipCap,
    gasFeeCap: tx.gasFeeCap,
    gasLimit: tx.gasLimit,
    to: tx.to,
    value: tx.value,
    data: tx.data,
    accessList: tx.accessList,
    descriptor: wallet.descriptor,
    extraParams,
    signature,
    publicKey: wallet.publicKey,
  })
}
