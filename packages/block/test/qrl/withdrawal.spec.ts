import { RLP } from '@theqrl/rlp'
import { bytesToHex, hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

const MAX_UINT64 = (1n << 64n) - 1n

// Three withdrawals, with what go-qrl makes of them: the RLP of each
// (rlp.EncodeToBytes) and the root of the first, and of all three
// (types.DeriveSha).
function withdrawals(): qrl.QRLWithdrawal[] {
  return [
    new qrl.QRLWithdrawal({ index: 0n, validatorIndex: 0n, address: address(0x11), amount: 0n }),
    new qrl.QRLWithdrawal({
      index: 1n,
      validatorIndex: 7n,
      address: address(0x22),
      amount: 1000000000n,
    }),
    new qrl.QRLWithdrawal({
      index: MAX_UINT64,
      validatorIndex: MAX_UINT64,
      address: address(0xff),
      amount: MAX_UINT64,
    }),
  ]
}
const SERIALIZED = [
  `0xf8458080b840${'11'.repeat(64)}80`,
  `0xf8490107b840${'22'.repeat(64)}843b9aca00`,
  `0xf85d88ffffffffffffffff88ffffffffffffffffb840${'ff'.repeat(64)}88ffffffffffffffff`,
] as const
const ROOT_OF_FIRST = `0x${'cd352b3c95a834cdcd13b0dcdf83ddd78807a1b959e57fa045dd262d86d0fbbf'}${'5e546db25f210f66d5f9a780bf3f8a3c2bac3e1db20b7f3eaaa3627444f008b1'}`
const ROOT_OF_ALL = `0x${'199cd5714fe124275f6aee33862bf82388190ce9b4735c40f50368a9755c17f7'}${'c60dc91f142e5349652babaf1e0dc7f601083d591eaee8df2f6359400a68c33b'}`
// go-qrl's types.EmptyWithdrawalsHash.
const EMPTY_ROOT = `0x${'a088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc6'}${'29084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e'}`

describe('QRLWithdrawal', () => {
  it('serializes a withdrawal as go-qrl does', () => {
    for (const [index, withdrawal] of withdrawals().entries()) {
      assert.strictEqual(bytesToHex(withdrawal.serialize()), SERIALIZED[index])

      const read = qrl.QRLWithdrawal.fromSerialized(hexToBytes(SERIALIZED[index]))
      assert.strictEqual(read.index, withdrawal.index)
      assert.strictEqual(read.validatorIndex, withdrawal.validatorIndex)
      assert.isTrue(read.address.equals(withdrawal.address))
      assert.strictEqual(read.amount, withdrawal.amount)
    }
  })

  it('derives the withdrawals root as go-qrl does', async () => {
    const all = withdrawals()

    assert.strictEqual(bytesToHex(await qrl.genQRLWithdrawalsRoot([])), EMPTY_ROOT)
    assert.strictEqual(bytesToHex(await qrl.genQRLWithdrawalsRoot(all.slice(0, 1))), ROOT_OF_FIRST)
    assert.strictEqual(bytesToHex(await qrl.genQRLWithdrawalsRoot(all)), ROOT_OF_ALL)
  })

  it('counts the amount of a withdrawal in Shor', () => {
    const [nothing, one, most] = withdrawals()

    assert.strictEqual(nothing.value(), 0n)
    assert.strictEqual(one.value(), 10n ** 18n)
    assert.strictEqual(most.value(), MAX_UINT64 * 10n ** 9n)
  })

  it('gives the JSON go-qrl gives', () => {
    assert.deepEqual(withdrawals()[1].toJSON(), {
      index: '0x1',
      validatorIndex: '0x7',
      address: address(0x22).toString(),
      amount: '0x3b9aca00',
    })
    assert.strictEqual(withdrawals()[2].toJSON().amount, '0xffffffffffffffff')
  })

  it('holds the index, the validator and the amount to 64 bits', () => {
    const data = { index: 1n, validatorIndex: 2n, address: address(3), amount: 4n }

    for (const field of ['index', 'validatorIndex', 'amount'] as const) {
      assert.throws(() => new qrl.QRLWithdrawal({ ...data, [field]: MAX_UINT64 + 1n }), field)
      assert.throws(() => new qrl.QRLWithdrawal({ ...data, [field]: -1n }), field)
      assert.strictEqual(new qrl.QRLWithdrawal({ ...data, [field]: MAX_UINT64 })[field], MAX_UINT64)
    }
  })

  it('reads only what go-qrl reads as a withdrawal', () => {
    const account = new Uint8Array(64).fill(0x22)
    const one = new Uint8Array([1])
    const refused: unknown[] = [
      // Not a list of four fields.
      one,
      [one, one, account],
      [one, one, account, one, one],
      // An address of another length.
      [one, one, account.subarray(1), one],
      [one, one, new Uint8Array(65), one],
      // An integer with leading zero bytes, or of more than 64 bits.
      [new Uint8Array([0]), one, account, one],
      [one, new Uint8Array([0, 1]), account, one],
      [one, one, account, new Uint8Array(9).fill(1)],
      // A list where a field is.
      [[one], one, account, one],
      [one, one, [account], one],
    ]
    for (const values of refused) {
      assert.throws(() => qrl.QRLWithdrawal.fromRaw(values))
      assert.throws(() => qrl.QRLWithdrawal.fromSerialized(RLP.encode(values as never)))
    }

    const read = qrl.QRLWithdrawal.fromRaw([
      new Uint8Array(0),
      new Uint8Array(8).fill(0xff),
      account,
      one,
    ])
    assert.strictEqual(read.index, 0n)
    assert.strictEqual(read.validatorIndex, MAX_UINT64)
    assert.strictEqual(read.amount, 1n)
  })
})
