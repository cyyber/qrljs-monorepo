import { assert, describe, it } from 'vitest'

import { bytesToHex, hexToBytes, qrl as qrlUtil } from '@theqrl/util'

import { qrl } from '../../src/index.ts'

import type { PrefixedHexString } from '@theqrl/util'

describe('QRLDynamicFeeTransaction', () => {
  const ADDRESS =
    'Qd5812f6cf4a0f645aa620cd57319a0ed649dd8f5519a9dde7770ae5b0e49e547985f35eb972a2a07041561aa39c65a3991478f9b1e6749e05277dcf58a9a8b72'
  const ADDRESS_HEX = `0x${ADDRESS.slice(1)}` as PrefixedHexString

  function baseTxData(): qrl.QRLDynamicFeeTxData {
    return {
      chainId: 1n,
      nonce: 2n,
      gasTipCap: 3n,
      gasFeeCap: 7n,
      gasLimit: 21000n,
    }
  }

  it('constructs a contract creation transaction', () => {
    const tx = qrl.createQRLContractCreationTransaction({
      ...baseTxData(),
      value: 11n,
      data: new Uint8Array([1, 2, 3]),
    })

    assert.strictEqual(tx.type, qrl.QRL_DYNAMIC_FEE_TX_TYPE)
    assert.isTrue(tx.isContractCreation())
    assert.strictEqual(tx.to, undefined)
    assert.strictEqual(tx.value, 11n)
    assert.strictEqual(tx.gasPrice(), 7n)
    assert.strictEqual(tx.cost(), 7n * 21000n + 11n)
  })

  it('constructs a contract call transaction from a QRL string', () => {
    const tx = qrl.createQRLContractCallTransaction({
      ...baseTxData(),
      to: ADDRESS,
    })

    assert.isFalse(tx.isContractCreation())
    assert.strictEqual(tx.to?.toHex(), ADDRESS_HEX)
  })

  it('constructs a contract call transaction from QRLAddress and bytes', () => {
    const address = qrlUtil.QRLAddress.fromString(ADDRESS)
    const fromAddress = qrl.createQRLContractCallTransaction({
      ...baseTxData(),
      to: address,
    })
    const fromBytes = qrl.createQRLContractCallTransaction({
      ...baseTxData(),
      to: hexToBytes(ADDRESS_HEX),
    })

    assert.strictEqual(fromAddress.to?.toHex(), ADDRESS_HEX)
    assert.strictEqual(fromBytes.to?.toHex(), ADDRESS_HEX)
  })

  it('rejects invalid transaction fields', () => {
    assert.throws(() => qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), chainId: -1n }))
    assert.throws(() => qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), nonce: -1n }))
    assert.throws(() =>
      qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), nonce: Number.MAX_SAFE_INTEGER + 1 }),
    )
    assert.throws(() =>
      qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), descriptor: new Uint8Array(2) }),
    )
    assert.throws(() =>
      qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), to: `q${ADDRESS.slice(1)}` }),
    )
  })

  it('takes a fee cap below the tip as go-qrl does', () => {
    // go-qrl decodes a transaction whose fee cap is below its tip, and gives
    // it this hash: it is when the transaction is run that it is refused.
    const serialized = hexToBytes(
      `0x02f858820539020703825208b840${'aa'.repeat(64)}0b83010203c083010000800506`,
    )
    const tx = qrl.QRLDynamicFeeTransaction.fromSerialized(serialized)
    assert.strictEqual(tx.gasTipCap, 7n)
    assert.strictEqual(tx.gasFeeCap, 3n)
    assert.deepEqual(tx.serialize(), serialized)
    assert.strictEqual(
      bytesToHex(tx.hash()),
      '0x2fea9e33989a03b9d85124786691068c28fa4bf4b1d88bfd43ead9111d573ce1308a0b852861b309aecc08401a99aab51fdbb87ed20c37a4eaa7924926bedf24',
    )

    const built = qrl.createQRLDynamicFeeTransaction({
      ...baseTxData(),
      gasFeeCap: 1n,
      gasTipCap: 2n,
    })
    assert.strictEqual(built.gasFeeCap, 1n)
    assert.strictEqual(built.gasTipCap, 2n)
  })

  it('keeps the nonce and the gas limit within 64 bits as go-qrl does', () => {
    const max = (1n << 64n) - 1n
    const tx = qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), nonce: max, gasLimit: max })

    assert.strictEqual(tx.nonce, max)
    assert.strictEqual(tx.gasLimit, max)
    assert.strictEqual(qrl.QRLDynamicFeeTransaction.fromSerialized(tx.serialize()).nonce, max)
    assert.throws(
      () => qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), nonce: max + 1n }),
      /nonce does not fit in 64 bits/,
    )
    assert.throws(
      () => qrl.createQRLDynamicFeeTransaction({ ...baseTxData(), gasLimit: max + 1n }),
      /gasLimit does not fit in 64 bits/,
    )

    // The other numbers of a transaction have no such bound.
    const wide = 1n << 300n
    assert.doesNotThrow(() =>
      qrl.createQRLDynamicFeeTransaction({
        ...baseTxData(),
        chainId: wide,
        gasTipCap: wide,
        gasFeeCap: wide,
        value: wide,
      }),
    )
  })

  it('accepts only 64-byte access list storage keys', () => {
    const withStorageKey = (storageKey: Uint8Array) =>
      qrl.createQRLDynamicFeeTransaction({
        ...baseTxData(),
        accessList: [
          { address: qrlUtil.QRLAddress.fromString(ADDRESS), storageKeys: [storageKey] },
        ],
      })

    assert.doesNotThrow(() => withStorageKey(new Uint8Array(64)))
    assert.throws(() => withStorageKey(new Uint8Array(32)), /storage key length=32/)
    assert.throws(() => withStorageKey(new Uint8Array(65)), /storage key length=65/)
  })

  it('defaults optional fields', () => {
    const tx = qrl.createQRLDynamicFeeTransaction(baseTxData())

    assert.strictEqual(tx.value, 0n)
    assert.deepEqual(tx.data, new Uint8Array(0))
    assert.deepEqual(tx.accessList, [])
    assert.deepEqual(tx.descriptor, new Uint8Array(qrl.QRL_DESCRIPTOR_BYTES))
    assert.deepEqual(tx.extraParams, new Uint8Array(0))
    // As in go-qrl, a transaction that is not signed has a signature and a
    // public key of zeros, of the lengths of ML-DSA-87.
    assert.deepEqual(tx.signature, new Uint8Array(qrl.QRL_MLDSA87_SIGNATURE_BYTES))
    assert.deepEqual(tx.publicKey, new Uint8Array(qrl.QRL_MLDSA87_PUBLIC_KEY_BYTES))
  })

  it('defensively copies mutable inputs', () => {
    const data = new Uint8Array([1, 2, 3])
    const descriptor = new Uint8Array([1, 0, 0])
    const extraParams = new Uint8Array([4])
    const signature = new Uint8Array([5])
    const publicKey = new Uint8Array([6])
    const storageKey = new Uint8Array(64).fill(7)
    const tx = qrl.createQRLDynamicFeeTransaction({
      ...baseTxData(),
      data,
      descriptor,
      extraParams,
      signature,
      publicKey,
      accessList: [
        {
          address: qrlUtil.QRLAddress.fromString(ADDRESS),
          storageKeys: [storageKey],
        },
      ],
    })

    data.fill(0)
    descriptor.fill(0)
    extraParams.fill(0)
    signature.fill(0)
    publicKey.fill(0)
    storageKey.fill(0)

    assert.strictEqual(bytesToHex(tx.data), '0x010203')
    assert.strictEqual(bytesToHex(tx.descriptor), '0x010000')
    assert.strictEqual(bytesToHex(tx.extraParams), '0x04')
    assert.strictEqual(tx.signature[0], 5)
    assert.strictEqual(tx.publicKey[0], 6)
    assert.strictEqual(bytesToHex(tx.accessList[0].storageKeys[0]), `0x${'07'.repeat(64)}`)
  })

  it('formats JSON with QRL address, hex quantities, and access list entries', () => {
    const storageKey = new Uint8Array(64)
    storageKey[63] = 0x7b
    const tx = qrl.createQRLDynamicFeeTransaction({
      ...baseTxData(),
      to: ADDRESS,
      value: 0x2an,
      data: new Uint8Array([0x12, 0x34]),
      accessList: [
        {
          address: qrlUtil.QRLAddress.fromString(ADDRESS),
          storageKeys: [storageKey],
        },
      ],
      descriptor: new Uint8Array([1, 2, 3]),
      extraParams: new Uint8Array([4, 5]),
      signature: new Uint8Array([6]),
      publicKey: new Uint8Array([7]),
    })

    const checksummedAddress = qrlUtil.QRLAddress.fromString(ADDRESS).toString()

    // The names and the forms go-qrl gives the fields of a transaction.
    assert.deepEqual(tx.toJSON(), {
      type: '0x2',
      chainId: '0x1',
      nonce: '0x2',
      to: checksummedAddress,
      gas: '0x5208',
      maxPriorityFeePerGas: '0x3',
      maxFeePerGas: '0x7',
      value: '0x2a',
      input: '0x1234',
      accessList: [
        {
          address: checksummedAddress,
          storageKeys: [`0x${'00'.repeat(63)}7b`],
        },
      ],
      descriptor: '0x010203',
      extraParams: '0x0405',
      signature: `0x06${'00'.repeat(4626)}`,
      publicKey: `0x07${'00'.repeat(2591)}`,
      hash: bytesToHex(tx.hash()),
    })
  })

  it('returns defensive copies from raw and signingRaw', () => {
    const storageKey = new Uint8Array(64)
    storageKey[0] = 0x07
    const tx = qrl.createQRLDynamicFeeTransaction({
      ...baseTxData(),
      to: ADDRESS,
      data: new Uint8Array([1, 2, 3]),
      accessList: [
        {
          address: qrlUtil.QRLAddress.fromString(ADDRESS),
          storageKeys: [storageKey],
        },
      ],
      descriptor: new Uint8Array([1, 0, 0]),
      extraParams: new Uint8Array([4]),
      signature: new Uint8Array([5]),
      publicKey: new Uint8Array([6]),
    })

    const raw = tx.raw()
    raw[7][0] = 0xff
    raw[8][0][1][0][0] = 0xff
    raw[9][0] = 0xff
    raw[10][0] = 0xff
    raw[11][0] = 0xff
    raw[12][0] = 0xff

    const signingRaw = tx.signingRaw()
    signingRaw[7][0] = 0xee
    signingRaw[8][0][1][0][0] = 0xee
    signingRaw[9][0] = 0xee
    signingRaw[10][0] = 0xee

    const freshRaw = tx.raw()
    assert.strictEqual(freshRaw[7][0], 1)
    assert.strictEqual(freshRaw[8][0][1][0][0], 0x07)
    assert.strictEqual(freshRaw[9][0], 1)
    assert.strictEqual(freshRaw[10][0], 4)
    assert.strictEqual(freshRaw[11][0], 5)
    assert.strictEqual(freshRaw[12][0], 6)
  })
})
