import { bytesToHex, qrl as qrlUtil } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

// The wallet of the seed 01 02 .. 30, and a transaction, as they were given
// to go-qrl: the hashes and the sender are those go-qrl has for them.
const SEED = Uint8Array.from({ length: 48 }, (_, i) => i + 1)
const ADDRESS = `0x${'82f78b319474280f1a3c9937c6160d0842588f4707a32594ca396ef7000b5f24'}${'864a7d72e74054643f1447f6165e4d49c6a54b6bd7fdf3e907f4182e3b4447c3'}`
// The transaction of chain 1, for the signer of chain 1.
const SIGNING_HASH = `0x${'046e49f42e0f2a5b621b108361965e10b6c5e24b309c9761b748aca8c10e8ad4'}${'073ae41f28704bc2ab2cb8f5d5d3c996555ac437ca924c0bfc96fb9914c496fa'}`
const SIGNED_HASH = `0x${'7df99dd9c16f84f8f0a11e8d80394031bc04b762207aac1f4cbfead076ae0e20'}${'faf233ac207f31816adc23084ba0340da12ef98681e7db1d2a7c9390f042fe18'}`
// The transaction that names no chain, for the signer of chain 5.
const SIGNING_HASH_5 = `0x${'60c32ab73da1830de76933b9839a8ad5c2d4cf5a3e64af175602468f1f70f98b'}${'aaa9724fef086ca69274775f86612b48978e23c0fc76e14653816a8fad0cfd7c'}`
const SIGNED_HASH_5 = `0x${'696ea359ec860fe96ac6013514ed5c4435ade944c299469973fc17a927e937e1'}${'913d08d45e63dcfc6c7ba8648415fac8663f1716cdc366555ec07ab213f6f6bc'}`

const wallet = qrl.QRLMLDSA87Wallet.fromSeed(SEED)
// go-qrl was asked for deterministic signatures, to have them made again here.
const deterministic: qrl.QRLWallet = {
  descriptor: wallet.descriptor,
  publicKey: wallet.publicKey,
  getAddress: () => wallet.getAddress(),
  sign: (digest) => wallet.sign(digest, { deterministic: true }),
}

function unsignedData(chainId = 1n): qrl.QRLDynamicFeeTxData {
  return {
    chainId,
    nonce: 7n,
    gasTipCap: 2n,
    gasFeeCap: 100n,
    gasLimit: 21000n,
    to: new Uint8Array(64).fill(0x0d),
    value: 5n,
    data: new TextEncoder().encode('qrl'),
    accessList: [
      {
        address: qrlUtil.QRLAddress.fromBytes(new Uint8Array(64).fill(0x0a)),
        storageKeys: [new Uint8Array(64).fill(0x01)],
      },
    ],
  }
}

function code(action: () => unknown): string {
  try {
    action()
  } catch (error) {
    assert.instanceOf(error, qrl.QRLSigningError)
    return (error as qrl.QRLSigningError).code
  }
  return assert.fail('Expected to be refused')
}

describe('QRLTxSigner', () => {
  it('gives the hash go-qrl signs', () => {
    const tx = new qrl.QRLDynamicFeeTransaction(unsignedData())
    const signer = qrl.createQRLTxSigner(1n)
    const none = new Uint8Array(0)

    assert.strictEqual(signer.chainId, 1n)
    assert.strictEqual(bytesToHex(signer.hash(tx, wallet.descriptor, none)), SIGNING_HASH)
    // The hash is of the chain of the signer, not of the one the transaction names.
    const unnamed = new qrl.QRLDynamicFeeTransaction(unsignedData(0n))
    assert.strictEqual(bytesToHex(signer.hash(unnamed, wallet.descriptor, none)), SIGNING_HASH)
    assert.strictEqual(
      bytesToHex(qrl.createQRLTxSigner(5n).hash(unnamed, wallet.descriptor, none)),
      SIGNING_HASH_5,
    )
    // It is of the descriptor and the extra parameters it is given, not of
    // those of the transaction.
    assert.notStrictEqual(bytesToHex(signer.hash(tx, new Uint8Array(3), none)), SIGNING_HASH)
    assert.notStrictEqual(
      bytesToHex(signer.hash(tx, wallet.descriptor, new Uint8Array(1))),
      SIGNING_HASH,
    )
    const described = new qrl.QRLDynamicFeeTransaction({
      ...unsignedData(),
      descriptor: wallet.descriptor,
    })
    assert.strictEqual(bytesToHex(described.getMessageToSign()), SIGNING_HASH)

    assert.strictEqual(
      code(() => qrl.createQRLTxSigner(-1n)),
      'INVALID_CHAIN_ID',
    )
  })

  it('signs a transaction as go-qrl does', () => {
    const tx = new qrl.QRLDynamicFeeTransaction(unsignedData())
    const signer = qrl.createQRLTxSigner(1n)

    const signed = qrl.signQRLTx(tx, signer, deterministic)
    assert.strictEqual(bytesToHex(signed.hash()), SIGNED_HASH)
    assert.deepEqual(signed.descriptor, wallet.descriptor)
    assert.deepEqual(signed.publicKey, wallet.publicKey)
    assert.strictEqual(signed.signature.length, qrl.QRL_MLDSA87_SIGNATURE_BYTES)
    assert.strictEqual(signed.extraParams.length, 0)
    // The transaction that was signed is as it was: with a signature of zeros.
    assert.deepEqual(tx.signature, new Uint8Array(qrl.QRL_MLDSA87_SIGNATURE_BYTES))

    // A transaction that names no chain is signed for the chain of the signer.
    const unnamed = new qrl.QRLDynamicFeeTransaction(unsignedData(0n))
    const forFive = qrl.signQRLTx(unnamed, qrl.createQRLTxSigner(5n), deterministic)
    assert.strictEqual(forFive.chainId, 5n)
    assert.strictEqual(bytesToHex(forFive.hash()), SIGNED_HASH_5)
    // One of another chain is refused.
    const ofTwo = new qrl.QRLDynamicFeeTransaction(unsignedData(2n))
    assert.strictEqual(
      code(() => qrl.signQRLTx(ofTwo, signer, wallet)),
      'INVALID_CHAIN_ID',
    )

    // As go-qrl signs, a transaction is not signed twice with one signature.
    const first = qrl.signQRLTx(tx, signer, wallet)
    const second = qrl.signQRLTx(tx, signer, wallet)
    assert.notDeepEqual(first.signature, second.signature)
    assert.notStrictEqual(bytesToHex(first.hash()), SIGNED_HASH)
    assert.strictEqual(bytesToHex(signer.sender(first).toBytes()), ADDRESS)
    assert.strictEqual(bytesToHex(signer.sender(second).toBytes()), ADDRESS)

    // What a wallet hands over is checked.
    const short: qrl.QRLWallet = { ...deterministic, sign: () => new Uint8Array(4626) }
    assert.strictEqual(
      code(() => qrl.signQRLTx(tx, signer, short)),
      'INVALID_SIGNATURE',
    )
    const keyless: qrl.QRLWallet = { ...deterministic, publicKey: new Uint8Array(0) }
    assert.strictEqual(
      code(() => qrl.signQRLTx(tx, signer, keyless)),
      'INVALID_PUBLIC_KEY_SIZE',
    )
  })

  it('signs a transaction with a seed, as go-qrl signs it', () => {
    const tx = new qrl.QRLDynamicFeeTransaction(unsignedData())
    const signer = qrl.createQRLTxSigner(1n)
    const hashBefore = bytesToHex(tx.hash())
    const asked = { deterministic: true }

    // With the seed of the wallet, with the one go-qrl keeps for an account,
    // a descriptor and the seed after it, and with the wallet.
    const extended = new Uint8Array([1, 0, 0, ...SEED])
    assert.deepEqual(wallet.getExtendedSeed(), extended)
    for (const key of [SEED, extended, wallet]) {
      const signed = tx.sign(key, asked)
      assert.strictEqual(bytesToHex(signed.hash()), SIGNED_HASH)
      assert.strictEqual(signed.chainId, 1n)
      assert.deepEqual(signed.descriptor, wallet.descriptor)
      assert.deepEqual(signed.publicKey, wallet.publicKey)
      assert.strictEqual(signed.extraParams.length, 0)
      assert.strictEqual(bytesToHex(signer.sender(signed).toBytes()), ADDRESS)
    }
    // The transaction, the seeds and the wallet are as they were.
    assert.strictEqual(bytesToHex(tx.hash()), hashBefore)
    assert.deepEqual(
      SEED,
      Uint8Array.from({ length: 48 }, (_, i) => i + 1),
    )
    assert.deepEqual(extended.subarray(3), SEED)
    assert.strictEqual(bytesToHex(tx.sign(wallet, asked).hash()), SIGNED_HASH)

    // As go-qrl signs, a transaction is not signed twice with one signature.
    const first = tx.sign(SEED)
    const second = tx.sign(SEED)
    assert.notDeepEqual(first.signature, second.signature)
    assert.notStrictEqual(bytesToHex(first.hash()), SIGNED_HASH)
    assert.strictEqual(bytesToHex(signer.sender(first).toBytes()), ADDRESS)
    assert.strictEqual(bytesToHex(signer.sender(second).toBytes()), ADDRESS)

    // It is signed for the chain it names, that of no chain too.
    const ofFive = new qrl.QRLDynamicFeeTransaction(unsignedData(5n)).sign(SEED)
    assert.strictEqual(ofFive.chainId, 5n)
    assert.strictEqual(bytesToHex(qrl.createQRLTxSigner(5n).sender(ofFive).toBytes()), ADDRESS)
    assert.strictEqual(
      code(() => signer.sender(ofFive)),
      'INVALID_CHAIN_ID',
    )
    const unnamed = new qrl.QRLDynamicFeeTransaction(unsignedData(0n)).sign(SEED)
    assert.strictEqual(unnamed.chainId, 0n)
    assert.strictEqual(bytesToHex(qrl.createQRLTxSigner(0n).sender(unnamed).toBytes()), ADDRESS)

    // The transaction of go-qrl is signed the same way.
    const wrapped = qrl.QRLTransaction.fromDynamicFee(unsignedData())
    assert.strictEqual(bytesToHex(wrapped.sign(SEED, asked).hash()), SIGNED_HASH)
    assert.strictEqual(bytesToHex(wrapped.hash()), hashBefore)
    // And so does signQRLTx, with the signer named.
    assert.strictEqual(bytesToHex(qrl.signQRLTx(tx, signer, wallet, asked).hash()), SIGNED_HASH)

    // What is not a seed is refused.
    assert.strictEqual(
      code(() => tx.sign(SEED.subarray(1))),
      'INVALID_SEED',
    )
    assert.strictEqual(
      code(() => tx.sign(new Uint8Array(0))),
      'INVALID_SEED',
    )
    assert.strictEqual(
      code(() => tx.sign(new Uint8Array([...extended, 0]))),
      'INVALID_SEED',
    )
    assert.strictEqual(
      code(() => tx.sign(new Uint8Array([2, 0, 0, ...SEED]))),
      'INVALID_DESCRIPTOR',
    )
    assert.strictEqual(
      code(() => tx.sign(new Uint8Array([1, 0, 1, ...SEED]))),
      'INVALID_DESCRIPTOR',
    )
    assert.strictEqual(
      code(() => tx.sign(bytesToHex(SEED) as unknown as Uint8Array)),
      'INVALID_SEED',
    )
    assert.strictEqual(
      code(() => tx.sign(undefined as unknown as Uint8Array)),
      'INVALID_SEED',
    )
  })

  it('gives a transaction its signature as go-qrl does', () => {
    // From go-qrl: tx.WithAuthValues(signer, ...) of the signer of chain
    // 1337, on a transaction of these fields.
    const made = (chainId: bigint): qrl.QRLDynamicFeeTransaction =>
      new qrl.QRLDynamicFeeTransaction({
        chainId,
        nonce: 2n,
        gasTipCap: 3n,
        gasFeeCap: 7n,
        gasLimit: 21000n,
        to: qrlUtil.QRLAddress.fromBytes(new Uint8Array(64).fill(0xaa)),
        value: 11n,
        data: new Uint8Array([1, 2, 3]),
        accessList: [
          {
            address: qrlUtil.QRLAddress.fromBytes(new Uint8Array(64).fill(0xbb)),
            storageKeys: [Uint8Array.from({ length: 64 }, (_, index) => (index === 63 ? 0x7b : 0))],
          },
        ],
        descriptor: new Uint8Array([1, 0, 0]),
        extraParams: new Uint8Array([4]),
        signature: new Uint8Array([5]),
        publicKey: new Uint8Array([6]),
      })
    const counting = (length: number): Uint8Array =>
      Uint8Array.from({ length }, (_, index) => (index % 251) + 1)
    const signer = qrl.createQRLTxSigner(1337n)
    const auth = (changes: Partial<qrl.QRLAuthValues> = {}): qrl.QRLAuthValues => ({
      signature: counting(4627),
      publicKey: counting(2592),
      descriptor: new Uint8Array([1, 0, 0]),
      extraParams: new Uint8Array(0),
      ...changes,
    })
    const GIVEN = `0x${'3ef097978db1fcb06d30566b36ac5794c2a5c774a10b864a0956bd37d7f3ce56'}${'ea27b532590ec06f6c7f56a04a4fc9eecabbbc6c6c84fac0600ad37f745972bf'}`

    const before = made(1337n)
    const hashBefore = bytesToHex(before.hash())
    const given = before.withAuthValues(signer, auth())
    assert.strictEqual(given.serialize().length, 7452)
    assert.strictEqual(bytesToHex(given.hash()), GIVEN)
    assert.deepEqual(given.signature, counting(4627))
    assert.deepEqual(given.publicKey, counting(2592))
    assert.strictEqual(given.extraParams.length, 0)
    // The transaction it was given to is as it was.
    assert.strictEqual(bytesToHex(before.hash()), hashBefore)
    assert.strictEqual(before.signature[0], 5)

    // A transaction that names no chain takes the chain of the signer.
    const unnamed = made(0n).withAuthValues(signer, auth())
    assert.strictEqual(unnamed.chainId, 1337n)
    assert.strictEqual(bytesToHex(unnamed.hash()), GIVEN)
    // Any signer of the chain will do: only its chain is asked for.
    assert.strictEqual(
      bytesToHex(made(0n).withAuthValues({ chainId: 1337n }, auth()).hash()),
      GIVEN,
    )

    // What the descriptor and the extra parameters say is not looked at.
    const other = made(1337n).withAuthValues(
      signer,
      auth({ descriptor: new Uint8Array([9, 8, 7]), extraParams: new Uint8Array([4, 5]) }),
    )
    assert.strictEqual(other.serialize().length, 7454)
    assert.strictEqual(
      bytesToHex(other.hash()),
      `0x${'f062826e94bb81eb4d4ef91ba34f80e834abded3e743815063fb0a93ef3bc2d7'}${'5830b7a48f63545191c5670324e2a27da193f5a5aa5a9e6c824585f0730befc8'}`,
    )

    // What go-qrl refuses, in its order: the chain, the signature, the
    // public key, the descriptor.
    const refusal = (chainId: bigint, changes: Partial<qrl.QRLAuthValues>): string =>
      code(() => made(chainId).withAuthValues(signer, auth(changes)))
    const wrong = {
      signature: counting(1),
      publicKey: counting(1),
      descriptor: new Uint8Array([1]),
    }
    assert.strictEqual(refusal(5n, {}), 'INVALID_CHAIN_ID')
    assert.strictEqual(refusal(5n, wrong), 'INVALID_CHAIN_ID')
    assert.strictEqual(refusal(1337n, { signature: counting(4626) }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal(1337n, { signature: counting(4628) }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal(1337n, { signature: new Uint8Array(0) }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal(1337n, wrong), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal(1337n, { publicKey: counting(2591) }), 'INVALID_PUBLIC_KEY_SIZE')
    assert.strictEqual(refusal(1337n, { publicKey: counting(2593) }), 'INVALID_PUBLIC_KEY_SIZE')
    assert.strictEqual(
      refusal(1337n, { publicKey: counting(2591), descriptor: new Uint8Array([1, 0]) }),
      'INVALID_PUBLIC_KEY_SIZE',
    )
    assert.strictEqual(refusal(1337n, { descriptor: new Uint8Array([1, 0]) }), 'INVALID_DESCRIPTOR')
    assert.strictEqual(
      refusal(1337n, { descriptor: new Uint8Array([1, 0, 0, 0]) }),
      'INVALID_DESCRIPTOR',
    )
  })

  it('derives the sender go-qrl derives', () => {
    const signer = qrl.createQRLTxSigner(1n)
    const signed = qrl.signQRLTx(
      new qrl.QRLDynamicFeeTransaction(unsignedData()),
      signer,
      deterministic,
    )

    assert.strictEqual(bytesToHex(signer.sender(signed).toBytes()), ADDRESS)
    assert.isTrue(signer.verify(signed))
    // As it comes off the wire.
    const decoded = qrl.QRLDynamicFeeTransaction.fromSerialized(signed.serialize())
    assert.strictEqual(bytesToHex(signer.sender(decoded).toBytes()), ADDRESS)

    const forFive = qrl.signQRLTx(
      new qrl.QRLDynamicFeeTransaction(unsignedData(0n)),
      qrl.createQRLTxSigner(5n),
      deterministic,
    )
    assert.strictEqual(bytesToHex(qrl.createQRLTxSigner(5n).sender(forFive).toBytes()), ADDRESS)
    assert.isFalse(signer.verify(forFive))
  })

  it('refuses what go-qrl refuses, in its order', () => {
    const signer = qrl.createQRLTxSigner(1n)
    const signed = qrl.signQRLTx(
      new qrl.QRLDynamicFeeTransaction(unsignedData()),
      signer,
      deterministic,
    )
    const fields = (): qrl.QRLDynamicFeeTxData => ({
      ...unsignedData(),
      descriptor: signed.descriptor,
      extraParams: signed.extraParams,
      signature: signed.signature,
      publicKey: signed.publicKey,
    })
    // The transactions are as they come off the wire, where a signature and
    // a public key can be of any length.
    const refusal = (
      changes: Partial<qrl.QRLDynamicFeeTxData>,
      by: qrl.QRLTxSigner = signer,
    ): string => {
      const tx = new qrl.QRLDynamicFeeTransaction({ ...fields(), ...changes }, { decoded: true })
      assert.isFalse(by.verify(tx))
      return code(() => by.sender(tx))
    }
    const flipped = (bytes: Uint8Array, at: number): Uint8Array => {
      const copy = new Uint8Array(bytes)
      copy[at] ^= 1
      return copy
    }
    const weak = new Uint8Array(2592)
    const other = qrl.QRLMLDSA87Wallet.fromSeed(new Uint8Array(48))

    // Each of the checks, in the order go-qrl makes them.
    assert.strictEqual(refusal({}, qrl.createQRLTxSigner(2n)), 'INVALID_CHAIN_ID')
    assert.strictEqual(refusal({ chainId: 2n }), 'INVALID_CHAIN_ID')
    assert.strictEqual(refusal({ extraParams: new Uint8Array(1) }), 'EXTRA_PARAMS_NOT_SUPPORTED')
    for (const type of [0, 2, 255]) {
      const descriptor = new Uint8Array([type, 0, 0])
      assert.strictEqual(refusal({ descriptor }), 'UNSUPPORTED_WALLET_TYPE')
    }
    assert.strictEqual(refusal({ signature: signed.signature.subarray(1) }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ signature: new Uint8Array(4628) }), 'INVALID_SIGNATURE')
    assert.strictEqual(
      refusal({ publicKey: signed.publicKey.subarray(1) }),
      'INVALID_PUBLIC_KEY_SIZE',
    )
    assert.strictEqual(refusal({ publicKey: new Uint8Array(2593) }), 'INVALID_PUBLIC_KEY_SIZE')
    assert.strictEqual(refusal({ publicKey: weak }), 'WEAK_PUBLIC_KEY')
    assert.strictEqual(refusal({ descriptor: new Uint8Array([1, 1, 0]) }), 'INVALID_DESCRIPTOR')
    assert.strictEqual(refusal({ descriptor: new Uint8Array([1, 0, 1]) }), 'INVALID_DESCRIPTOR')
    assert.strictEqual(refusal({ signature: flipped(signed.signature, 100) }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ publicKey: flipped(signed.publicKey, 100) }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ publicKey: other.publicKey }), 'INVALID_SIGNATURE')
    // The signature is over every field of the transaction.
    assert.strictEqual(refusal({ nonce: 8n }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ gasTipCap: 3n }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ gasFeeCap: 101n }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ gasLimit: 21001n }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ to: undefined }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ value: 6n }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ data: new Uint8Array(0) }), 'INVALID_SIGNATURE')
    assert.strictEqual(refusal({ accessList: [] }), 'INVALID_SIGNATURE')

    // A transaction that fails more than one check is refused by the first.
    assert.strictEqual(
      refusal({ extraParams: new Uint8Array(1) }, qrl.createQRLTxSigner(2n)),
      'INVALID_CHAIN_ID',
    )
    assert.strictEqual(
      refusal({ extraParams: new Uint8Array(1), descriptor: new Uint8Array(3) }),
      'EXTRA_PARAMS_NOT_SUPPORTED',
    )
    assert.strictEqual(
      refusal({ descriptor: new Uint8Array(3), signature: new Uint8Array(0) }),
      'UNSUPPORTED_WALLET_TYPE',
    )
    assert.strictEqual(
      refusal({ signature: new Uint8Array(0), publicKey: weak }),
      'INVALID_SIGNATURE',
    )
    assert.strictEqual(
      refusal({ signature: new Uint8Array(0), descriptor: new Uint8Array([1, 0, 9]) }),
      'INVALID_SIGNATURE',
    )
    assert.strictEqual(
      refusal({ publicKey: weak, descriptor: new Uint8Array([1, 0, 9]) }),
      'WEAK_PUBLIC_KEY',
    )
    // A transaction that is not signed has no sender.
    assert.strictEqual(
      code(() => signer.sender(new qrl.QRLDynamicFeeTransaction(unsignedData()))),
      'UNSUPPORTED_WALLET_TYPE',
    )
  })
})
