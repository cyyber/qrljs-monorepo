import { keccak_512 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { RLP } from '@theqrl/rlp'
import { bytesToHex, qrl as qrlUtil } from '@theqrl/util'

import { qrl } from '../../src/index.ts'

describe('QRLTransaction', () => {
  const ADDRESS =
    'Qd5812f6cf4a0f645aa620cd57319a0ed649dd8f5519a9dde7770ae5b0e49e547985f35eb972a2a07041561aa39c65a3991478f9b1e6749e05277dcf58a9a8b72'

  function txData(overrides: Partial<qrl.QRLDynamicFeeTxData> = {}): qrl.QRLDynamicFeeTxData {
    return {
      chainId: 1n,
      nonce: 2n,
      gasTipCap: 3n,
      gasFeeCap: 7n,
      gasLimit: 21000n,
      to: ADDRESS,
      value: 11n,
      data: new Uint8Array([1, 2, 3]),
      descriptor: new Uint8Array([1, 0, 0]),
      extraParams: new Uint8Array([4]),
      signature: new Uint8Array([5]),
      publicKey: new Uint8Array([6]),
      ...overrides,
    }
  }

  it('serializes and deserializes a QRL dynamic fee transaction', () => {
    const tx = qrl.createQRLDynamicFeeTransaction(txData())
    const serialized = tx.serialize()
    const decoded = qrl.QRLDynamicFeeTransaction.fromSerialized(serialized)

    assert.strictEqual(serialized[0], qrl.QRL_DYNAMIC_FEE_TX_TYPE)
    assert.strictEqual(decoded.chainId, tx.chainId)
    assert.strictEqual(decoded.nonce, tx.nonce)
    assert.strictEqual(decoded.gasTipCap, tx.gasTipCap)
    assert.strictEqual(decoded.gasFeeCap, tx.gasFeeCap)
    assert.strictEqual(decoded.gasLimit, tx.gasLimit)
    assert.strictEqual(decoded.to?.toHex(), tx.to?.toHex())
    assert.strictEqual(decoded.value, tx.value)
    assert.strictEqual(bytesToHex(decoded.data), bytesToHex(tx.data))
    assert.strictEqual(bytesToHex(decoded.descriptor), bytesToHex(tx.descriptor))
    assert.strictEqual(bytesToHex(decoded.extraParams), bytesToHex(tx.extraParams))
    assert.strictEqual(bytesToHex(decoded.signature), bytesToHex(tx.signature))
    assert.strictEqual(bytesToHex(decoded.publicKey), bytesToHex(tx.publicKey))
  })

  it('wraps dynamic fee transactions', () => {
    const tx = qrl.QRLTransaction.fromDynamicFee(txData())
    const decoded = qrl.QRLTransaction.fromSerialized(tx.serialize())

    assert.strictEqual(tx.type(), qrl.QRL_DYNAMIC_FEE_TX_TYPE)
    assert.strictEqual(decoded.type(), tx.type())
    assert.strictEqual(decoded.chainId(), tx.chainId())
    assert.strictEqual(decoded.nonce(), tx.nonce())
    assert.strictEqual(decoded.to()?.toHex(), tx.to()?.toHex())
    assert.strictEqual(decoded.gasPrice(), tx.gasPrice())
    assert.strictEqual(decoded.cost(), tx.cost())
    assert.isFalse(decoded.isContractCreation())
  })

  it('keeps transaction hash stable', () => {
    const tx = qrl.createQRLDynamicFeeTransaction(txData())

    assert.strictEqual(bytesToHex(tx.hash()), bytesToHex(tx.hash()))
    assert.strictEqual(tx.hash().length, 64)
    assert.strictEqual(tx.getMessageToSign().length, 64)
  })

  it('makes and decodes a transaction with the signature and the public key go-qrl gives it', () => {
    // From go-qrl: the hash of types.NewTx(...) of these fields, and of the
    // transaction it decodes of them, for a signature and a public key of
    // several lengths.
    const fields = (signature?: Uint8Array, publicKey?: Uint8Array): qrl.QRLDynamicFeeTxData => ({
      chainId: 1337n,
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
      signature,
      publicKey,
    })
    const counting = (length: number): Uint8Array =>
      Uint8Array.from({ length }, (_, index) => (index % 251) + 1)
    const ofTheLengths = `0x${'f7196bee97a05f2b98e1082351d0181ce956d668a79928ad9748e61d465f99d5'}${'f9c21f8338328fb09c59bf4697adb54943344b868a8d31e45fa6aa236c5511a9'}`

    const cases: [
      signature: Uint8Array | undefined,
      publicKey: Uint8Array | undefined,
      made: string,
      decodedSize: number,
      decoded: string,
    ][] = [
      [
        undefined,
        undefined,
        `0x${'249b449e4b461b15c4c2ef6a2f72f127677bca04dadba7f2cc218dedd6508cd2'}${'e28ffa52897e2bbfd02eda417748f220ff9b980a2e9155abe02acfc7d5e67036'}`,
        228,
        `0x${'cb8057b44c6dfe6d904673314f7ec0e4adc2f9905d83af98aabec1f73a1e86c6'}${'0d44cab92a02210791f6e96753f8bc8da1e8e3c11128bc698d8ba62715a2c9fc'}`,
      ],
      [
        new Uint8Array([5]),
        new Uint8Array([6]),
        `0x${'de67d6b627eb3a4a88586eddda3d78dde0c5cf7184ddd2e1eb4790ccbf2740c7'}${'54c4b068e4faf8880d97185e3cbceea38b0f40f7a9b2f886aca4996f80863436'}`,
        228,
        `0x${'09abf9496be06bfbdc5fe3ea31a24eaa88518eb1ad2354ac24529bd95c5abb68'}${'d1f17dc68428d8a08f68678e6d4d715dc3c8e533a5ad7d15a89d0a84500ce470'}`,
      ],
      [
        counting(5000),
        counting(3000),
        ofTheLengths,
        8233,
        `0x${'456e52772669de73c85bb99973b21e69d850e2c93eda07f9888705ee46bed0f2'}${'3fa9f1cdfe04529b8010e7441f6dfb88afcf3f03d24b2fd0fcf4b6fbc19657ad'}`,
      ],
      [counting(4627), counting(2592), ofTheLengths, 7452, ofTheLengths],
    ]
    for (const [signature, publicKey, made, decodedSize, decoded] of cases) {
      // A transaction that is made has both of the lengths of ML-DSA-87:
      // what it is given is filled with zeros, or cut.
      const tx = new qrl.QRLDynamicFeeTransaction(fields(signature, publicKey))
      assert.strictEqual(tx.signature.length, qrl.QRL_MLDSA87_SIGNATURE_BYTES)
      assert.strictEqual(tx.publicKey.length, qrl.QRL_MLDSA87_PUBLIC_KEY_BYTES)
      assert.strictEqual(tx.serialize().length, 7452)
      assert.strictEqual(bytesToHex(tx.hash()), made)

      // One that is decoded keeps what it came with.
      const kept = new qrl.QRLDynamicFeeTransaction(fields(signature, publicKey), { decoded: true })
      assert.strictEqual(kept.signature.length, signature?.length ?? 0)
      assert.strictEqual(kept.publicKey.length, publicKey?.length ?? 0)
      const wire = kept.serialize()
      assert.strictEqual(wire.length, decodedSize)
      const read = qrl.QRLDynamicFeeTransaction.fromSerialized(wire)
      assert.deepEqual(read.signature, kept.signature)
      assert.deepEqual(read.publicKey, kept.publicKey)
      assert.strictEqual(bytesToHex(read.hash()), decoded)
      assert.deepEqual(read.serialize(), wire)
      assert.strictEqual(bytesToHex(qrl.QRLTransaction.fromSerialized(wire).hash()), decoded)
    }

    // With nothing but what a transaction needs.
    const bare = new qrl.QRLDynamicFeeTransaction({
      chainId: 1n,
      nonce: 0n,
      gasTipCap: 0n,
      gasFeeCap: 1n,
      gasLimit: 21000n,
    })
    assert.strictEqual(bare.serialize().length, 7245)
    assert.strictEqual(
      bytesToHex(bare.hash()),
      `0x${'7a31d9f68847e87e39f74fdabc801063beda4a7af7c1ee61947c21d564efb57a'}${'8441583174cec07f0072111b92b15b2fb59d27db85880a4449462eb5adc60c9d'}`,
    )
    assert.strictEqual(bytesToHex(qrl.QRLTransaction.fromDynamicFee(fields()).hash()), cases[0][2])
  })

  it('matches go-qrl transaction hashes and signing hashes', () => {
    // From go-qrl: types.NewTx(...).Hash() and types.NewZondSigner(chainId).Hash(...),
    // with a signature and a public key of ML-DSA-87 length.
    const call = qrl.createQRLDynamicFeeTransaction({
      chainId: 1337n,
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
      signature: new Uint8Array(4627).fill(5),
      publicKey: new Uint8Array(2592).fill(6),
    })
    const create = qrl.createQRLDynamicFeeTransaction({
      chainId: 1n,
      nonce: 0n,
      gasTipCap: 0n,
      gasFeeCap: 1n,
      gasLimit: 100000n,
      value: 0n,
      data: new Uint8Array([0x60, 0x00, 0x60, 0x00, 0xf3]),
      descriptor: new Uint8Array([1, 0, 0]),
      signature: new Uint8Array(4627).fill(9),
      publicKey: new Uint8Array(2592).fill(8),
    })

    assert.strictEqual(call.serialize().length, 7452)
    assert.strictEqual(
      bytesToHex(call.hash()),
      `0x${'39850a2f69c8a07603f83a87612a498d1b1f019831a9c8eb97ff8b574969f541'}${'a8cc6f1ca110b5d3b753a271e7153d7808a5ac61f9bfc3b450916be63aec6775'}`,
    )
    assert.strictEqual(
      bytesToHex(call.getMessageToSign()),
      `0x${'30aa62645cd571f19f9fab8e8504fdcceb6e1b7930a26f90a5526ecb33083086'}${'9836d6a0c14755ff0a5feb2410ed1fd60e31380ecd4ee3ee92bfb4f2ae78a746'}`,
    )
    assert.strictEqual(create.serialize().length, 7251)
    assert.strictEqual(
      bytesToHex(create.hash()),
      `0x${'b51444ee15a3a8a9a19874e6439cf759509e82f0e3bfed8608ddaf2b66240b9a'}${'f4cbbb7ebd08671c99370c5d82f2a938dff81860d41b891929799def507bf552'}`,
    )
    assert.strictEqual(
      bytesToHex(create.getMessageToSign()),
      `0x${'d7b36a6e18b56df6db9bdbf68aa595e176658b6e22b924ca7e966f44bf6b6827'}${'d2cd76d3204d7e4554f43a4db3da3874a2bab3263b2321e8f6b5dc212c1a6340'}`,
    )
    // The hash covers the serialized transaction, type byte included.
    assert.strictEqual(bytesToHex(call.hash()), bytesToHex(keccak_512(call.serialize())))
  })

  it('uses descriptor and extraParams in the signing hash', () => {
    const tx = qrl.createQRLDynamicFeeTransaction(txData())
    const changedDescriptor = qrl.createQRLDynamicFeeTransaction(
      txData({ descriptor: new Uint8Array([2, 0, 0]) }),
    )
    const changedExtraParams = qrl.createQRLDynamicFeeTransaction(
      txData({ extraParams: new Uint8Array([9]) }),
    )

    assert.notStrictEqual(
      bytesToHex(tx.getMessageToSign()),
      bytesToHex(changedDescriptor.getMessageToSign()),
    )
    assert.notStrictEqual(
      bytesToHex(tx.getMessageToSign()),
      bytesToHex(changedExtraParams.getMessageToSign()),
    )
  })

  it('does not include signature or public key in the signing hash', () => {
    const tx = qrl.createQRLDynamicFeeTransaction(txData())
    const changedAuth = qrl.createQRLDynamicFeeTransaction(
      txData({
        signature: new Uint8Array([9, 9]),
        publicKey: new Uint8Array([8, 8]),
      }),
    )

    assert.strictEqual(
      bytesToHex(tx.getMessageToSign()),
      bytesToHex(changedAuth.getMessageToSign()),
    )
    assert.notStrictEqual(bytesToHex(tx.hash()), bytesToHex(changedAuth.hash()))
  })

  it('rejects a serialized access list storage key that is not 64 bytes', () => {
    const address = qrlUtil.QRLAddress.fromString(ADDRESS)
    const tx = qrl.createQRLDynamicFeeTransaction(
      txData({ accessList: [{ address, storageKeys: [new Uint8Array(64).fill(7)] }] }),
    )
    const serializeWithStorageKey = (storageKey: Uint8Array) => {
      const raw = tx.raw()
      raw[8][0][1][0] = storageKey
      return Uint8Array.from([qrl.QRL_DYNAMIC_FEE_TX_TYPE, ...RLP.encode(raw)])
    }

    const decoded = qrl.QRLDynamicFeeTransaction.fromSerialized(
      serializeWithStorageKey(new Uint8Array(64).fill(8)),
    )
    assert.strictEqual(bytesToHex(decoded.accessList[0].storageKeys[0]), `0x${'08'.repeat(64)}`)
    assert.throws(
      () =>
        qrl.QRLDynamicFeeTransaction.fromSerialized(serializeWithStorageKey(new Uint8Array(32))),
      /storage key length=32/,
    )
  })

  it('rejects a serialized integer with leading zero bytes as go-qrl does', () => {
    const tx = qrl.createQRLDynamicFeeTransaction(
      txData({ to: qrlUtil.QRLAddress.fromString(ADDRESS), value: 5n }),
    )
    const serializeWithField = (index: number, field: Uint8Array) => {
      const raw: Uint8Array[] = tx.raw() as unknown as Uint8Array[]
      raw[index] = field
      return Uint8Array.from([qrl.QRL_DYNAMIC_FEE_TX_TYPE, ...RLP.encode(raw)])
    }

    // The chain id, the nonce, the tip, the fee cap, the gas limit and the value.
    for (const index of [0, 1, 2, 3, 4, 6]) {
      const field = (tx.raw() as unknown as Uint8Array[])[index]
      assert.doesNotThrow(() =>
        qrl.QRLDynamicFeeTransaction.fromSerialized(serializeWithField(index, field)),
      )
      // The same number with a zero byte before it, and zero as a byte of its own.
      for (const padded of [Uint8Array.from([0, ...field]), new Uint8Array([0])]) {
        assert.throws(
          () => qrl.QRLDynamicFeeTransaction.fromSerialized(serializeWithField(index, padded)),
          /leading zero bytes/,
          `field ${index}`,
        )
      }
    }
  })

  it('rejects a serialized nonce or gas limit of more than 64 bits as go-qrl does', () => {
    const tx = qrl.createQRLDynamicFeeTransaction(txData())
    const serializeWithField = (index: number, field: Uint8Array) => {
      const raw: Uint8Array[] = tx.raw() as unknown as Uint8Array[]
      raw[index] = field
      return Uint8Array.from([qrl.QRL_DYNAMIC_FEE_TX_TYPE, ...RLP.encode(raw)])
    }

    // The nonce and the gas limit.
    for (const index of [1, 4]) {
      assert.doesNotThrow(() =>
        qrl.QRLDynamicFeeTransaction.fromSerialized(
          serializeWithField(index, new Uint8Array(8).fill(0xff)),
        ),
      )
      assert.throws(
        () =>
          qrl.QRLDynamicFeeTransaction.fromSerialized(
            serializeWithField(index, Uint8Array.from([1, ...new Uint8Array(8)])),
          ),
        /does not fit in 64 bits/,
      )
    }
  })

  it('rejects unsupported serialized transaction types', () => {
    assert.throws(() => qrl.QRLDynamicFeeTransaction.fromSerialized(new Uint8Array([1, 2, 3])))
    assert.throws(() => qrl.QRLTransaction.fromSerialized(new Uint8Array([1, 2, 3])))
  })

  it('wraps contract creation transactions and returns copied calldata', () => {
    const tx = qrl.QRLTransaction.fromDynamicFee(txData({ to: undefined }))

    assert.isTrue(tx.isContractCreation())
    assert.strictEqual(tx.to(), undefined)

    const data = tx.data()
    data[0] = 0xff
    assert.strictEqual(tx.data()[0], 1)
  })
})
