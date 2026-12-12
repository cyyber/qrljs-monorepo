import { RLP } from '@theqrl/rlp'
import { bytesToHex, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

// go-qrl's types.EmptyRootHash.
const EMPTY_ROOT = `0x${'a088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc6'}${'29084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e'}`

describe('QRLBlockHeader', () => {
  it('uses deterministic defaults and hash copies', () => {
    const first = new qrl.QRLBlockHeader()
    const second = new qrl.QRLBlockHeader()
    const firstHash = first.hash()

    firstHash.fill(9)

    assert.strictEqual(first.number, 0n)
    assert.strictEqual(first.timestamp, 0n)
    assert.strictEqual(first.hash().length, 64)
    assert.strictEqual(first.toJSON().transactionsRoot, EMPTY_ROOT)
    assert.strictEqual(first.toJSON().receiptsRoot, EMPTY_ROOT)
    assert.strictEqual(first.toJSON().withdrawalsRoot, EMPTY_ROOT)
    assert.strictEqual(first.raw().length, 14)
    assert.strictEqual(bytesToHex(first.hash()), bytesToHex(second.hash()))
    assert.notStrictEqual(bytesToHex(first.hash()), bytesToHex(firstHash))
  })

  it('matches go-qrl block hashes', () => {
    // From go-qrl: (*types.Header).Hash() of a header with these fields, and of
    // one with no transactions, receipts or withdrawals and every other field
    // zero.
    const logsBloom = new Uint8Array(qrl.QRL_LOGS_BLOOM_BYTES)
    logsBloom[0] = 0x05
    logsBloom[255] = 0x50
    const header = new qrl.QRLBlockHeader({
      parentHash: new Uint8Array(64).fill(1),
      coinbase: address(2),
      stateRoot: new Uint8Array(64).fill(3),
      transactionsRoot: new Uint8Array(64).fill(4),
      receiptsRoot: new Uint8Array(64).fill(5),
      logsBloom,
      number: 6n,
      gasLimit: 7n,
      gasUsed: 8n,
      timestamp: 9n,
      extraData: new Uint8Array([10, 11]),
      random: new Uint8Array(64).fill(12),
      baseFee: 13n,
      withdrawalsRoot: new Uint8Array(64).fill(14),
    })

    assert.strictEqual(
      bytesToHex(header.hash()),
      `0x${'9ab39c0f5d50bc36a284f7ed72358ff92a96f5826b771da33ae4f3cc9aacc1a9'}${'d87f46053324914bce61a9b7a385ad191bd9ff0ed1483a195087d0be9408ffff'}`,
    )
    assert.strictEqual(
      bytesToHex(new qrl.QRLBlockHeader().hash()),
      `0x${'7d1d9c3fd49c98e7aea828d3df2b2db9aefcb92fa2a6c88710d81b5da9170981'}${'acae28af0e665c1ebb2b8fb32679d7aa3f4ca84c28d011b2da08c10d210a2a5a'}`,
    )
  })

  it('accepts custom local block context', () => {
    const header = new qrl.QRLBlockHeader({
      parentHash: new Uint8Array(64).fill(1),
      coinbase: address(2),
      number: 3n,
      timestamp: 4n,
      gasLimit: 5n,
      gasUsed: 6n,
      baseFee: 7n,
      extraData: new Uint8Array([8]),
    })
    const json = header.toJSON()

    assert.strictEqual(json.number, '0x3')
    assert.strictEqual(json.timestamp, '0x4')
    assert.strictEqual(json.gasLimit, '0x5')
    assert.strictEqual(json.gasUsed, '0x6')
    assert.strictEqual(json.baseFeePerGas, '0x7')
    assert.strictEqual(json.extraData, '0x08')
    assert.strictEqual(json.miner, address(2).toString())
  })

  it('validates fixed-width fields', () => {
    assert.throws(() => new qrl.QRLBlockHeader({ parentHash: new Uint8Array(63) }))
    assert.throws(() => new qrl.QRLBlockHeader({ parentHash: new Uint8Array(32) }))
    assert.throws(() => new qrl.QRLBlockHeader({ random: new Uint8Array(32) }))
    assert.throws(() => new qrl.QRLBlockHeader({ logsBloom: new Uint8Array(255) }))
    assert.throws(() => new qrl.QRLBlockHeader({ withdrawalsRoot: new Uint8Array(63) }))
    for (const root of ['stateRoot', 'transactionsRoot', 'receiptsRoot', 'withdrawalsRoot']) {
      assert.throws(() => new qrl.QRLBlockHeader({ [root]: new Uint8Array(32) }), root)
    }
    assert.throws(() => new qrl.QRLBlockHeader({ number: -1n }))
  })

  it('gives the base fee of the next block as go-qrl does', () => {
    // From go-qrl: eip1559.CalcBaseFee of a parent with this gas limit, gas
    // used and base fee.
    const cases: Array<[gasLimit: bigint, gasUsed: bigint, baseFee: bigint, next: bigint]> = [
      // Half of the gas limit used: it stays.
      [10000000n, 5000000n, 1000000000n, 1000000000n],
      [5001n, 2500n, 100000000000n, 100000000000n],
      // More: it goes up, by an eighth at most and by 1 at least.
      [10000000n, 10000000n, 1000000000n, 1125000000n],
      [10000000n, 5000001n, 1000000000n, 1000000025n],
      [10000000n, 5000001n, 7n, 8n],
      [10000000n, 9000000n, 7n, 8n],
      [10000000n, 10000000n, 0n, 1n],
      [20000000n, 20000000n, 100000000000n, 112500000000n],
      [5001n, 2501n, 100000000000n, 100005000000n],
      // Less: it goes down, by an eighth at most.
      [10000000n, 0n, 1000000000n, 875000000n],
      [10000000n, 4999999n, 1000000000n, 999999975n],
      [10000000n, 0n, 7n, 7n],
      [10000000n, 0n, 8n, 7n],
      [10000000n, 0n, 0n, 0n],
      [5000n, 0n, 100000000000n, 87500000000n],
    ]
    for (const [gasLimit, gasUsed, baseFee, next] of cases) {
      const header = new qrl.QRLBlockHeader({ gasLimit, gasUsed, baseFee })
      assert.strictEqual(header.calcNextBaseFee(), next, `${gasLimit} ${gasUsed} ${baseFee}`)
    }
    // A base fee is of any size.
    assert.strictEqual(
      new qrl.QRLBlockHeader({
        gasLimit: 20000000n,
        gasUsed: 13000000n,
        baseFee: (1n << 256n) - 1n,
      }).calcNextBaseFee(),
      120134292583715552751954896946513704397767609090602085190937243408209872001432n,
    )
    assert.strictEqual(qrl.QRL_INITIAL_BASE_FEE, 100000000000n)
  })

  it('checks a header against its parent in the order of go-qrl', () => {
    // The rules of go-qrl's verifyHeader, each with the limits it has in
    // go-qrl's params, and the first of them for a header that breaks several.
    const parent = new qrl.QRLBlockHeader({
      number: 10n,
      timestamp: 1000n,
      gasLimit: 10000000n,
      gasUsed: 10000000n,
      baseFee: 1000n,
    })
    const child: qrl.QRLBlockHeaderData = {
      parentHash: parent.hash(),
      number: 11n,
      timestamp: 1001n,
      gasLimit: 5000n,
      gasUsed: 5000n,
      baseFee: 1125n,
      extraData: new Uint8Array(32),
    }
    const refusal = (data: qrl.QRLBlockHeaderData): string => {
      try {
        new qrl.QRLBlockHeader({ ...child, ...data }).validate(parent)
      } catch (error) {
        assert.instanceOf(error, qrl.QRLBlockValidationError)
        return (error as qrl.QRLBlockValidationError).code
      }
      return ''
    }

    assert.strictEqual(refusal({}), '')
    assert.strictEqual(refusal({ gasLimit: 20000000n, gasUsed: 20000000n }), '')
    assert.strictEqual(refusal({ gasLimit: 20000000n, gasUsed: 0n, extraData: undefined }), '')

    assert.strictEqual(refusal({ parentHash: new Uint8Array(64).fill(1) }), 'UNKNOWN_ANCESTOR')
    assert.strictEqual(refusal({ extraData: new Uint8Array(33) }), 'EXTRA_DATA_TOO_LONG')
    assert.strictEqual(refusal({ timestamp: 1000n }), 'INVALID_TIMESTAMP')
    assert.strictEqual(refusal({ timestamp: 999n }), 'INVALID_TIMESTAMP')
    assert.strictEqual(refusal({ gasLimit: 20000001n }), 'GAS_LIMIT_TOO_HIGH')
    assert.strictEqual(refusal({ gasUsed: 5001n }), 'GAS_USED_ABOVE_GAS_LIMIT')
    assert.strictEqual(refusal({ number: 10n }), 'INVALID_NUMBER')
    assert.strictEqual(refusal({ number: 12n }), 'INVALID_NUMBER')
    assert.strictEqual(refusal({ gasLimit: 4999n, gasUsed: 0n }), 'GAS_LIMIT_TOO_LOW')
    assert.strictEqual(refusal({ baseFee: 1124n }), 'INVALID_BASE_FEE')
    assert.strictEqual(refusal({ baseFee: 1126n }), 'INVALID_BASE_FEE')
    assert.strictEqual(refusal({ baseFee: 1000n }), 'INVALID_BASE_FEE')

    // More than one rule broken: the first of go-qrl's order.
    const broken: Array<[string, qrl.QRLBlockHeaderData]> = [
      ['UNKNOWN_ANCESTOR', { parentHash: new Uint8Array(64) }],
      ['EXTRA_DATA_TOO_LONG', { extraData: new Uint8Array(33) }],
      ['INVALID_TIMESTAMP', { timestamp: 1n }],
      ['GAS_LIMIT_TOO_HIGH', { gasLimit: 20000001n }],
      ['GAS_USED_ABOVE_GAS_LIMIT', { gasUsed: 20000002n }],
      ['INVALID_NUMBER', { number: 13n }],
      ['INVALID_BASE_FEE', { baseFee: 1n }],
    ]
    for (let first = 0; first < broken.length; first++) {
      let data: qrl.QRLBlockHeaderData = {}
      for (const [, change] of broken.slice(first)) {
        data = { ...data, ...change }
      }
      assert.strictEqual(refusal(data), broken[first][0])
    }
    // A gas limit below the lowest is looked at after the gas used and the number.
    assert.strictEqual(refusal({ gasLimit: 4999n }), 'GAS_USED_ABOVE_GAS_LIMIT')
    assert.strictEqual(refusal({ gasLimit: 4999n, gasUsed: 0n, number: 12n }), 'INVALID_NUMBER')
    assert.strictEqual(refusal({ gasLimit: 4999n, gasUsed: 0n, baseFee: 1n }), 'GAS_LIMIT_TOO_LOW')
  })

  it('reads a header back from its bytes', () => {
    const header = new qrl.QRLBlockHeader({
      parentHash: new Uint8Array(64).fill(1),
      coinbase: address(2),
      number: 1n << 70n,
      gasLimit: (1n << 64n) - 1n,
      gasUsed: 8n,
      timestamp: 9n,
      extraData: new Uint8Array([10, 11]),
      baseFee: 1n << 300n,
    })
    const serialized = header.serialize()
    const read = qrl.QRLBlockHeader.fromSerialized(serialized)

    assert.deepEqual(serialized, RLP.encode(header.raw() as never))
    assert.deepEqual(read.serialize(), serialized)
    assert.deepEqual(read.hash(), header.hash())
    assert.deepEqual(read.toJSON(), header.toJSON())
  })

  it('reads only what go-qrl reads as a header', () => {
    const raw = new qrl.QRLBlockHeader({ number: 6n, gasLimit: 7n, baseFee: 13n }).raw()
    const changed = (index: number, value: unknown): unknown[] => {
      const fields: unknown[] = [...raw]
      fields[index] = value
      return fields
    }
    const refused: unknown[] = [
      new Uint8Array(0),
      // Not the 14 fields of a header.
      raw.slice(0, 13),
      [...raw, new Uint8Array(64)],
      changed(10, []),
      // A hash, an address or a bloom of another length.
      changed(0, new Uint8Array(63)),
      changed(1, new Uint8Array(65)),
      changed(5, new Uint8Array(255)),
      changed(11, new Uint8Array(0)),
      changed(13, new Uint8Array(32)),
      // An integer with leading zero bytes.
      changed(6, new Uint8Array([0])),
      changed(7, new Uint8Array([0, 7])),
      changed(12, new Uint8Array([0, 13])),
      // The gas limit, the gas used or the time of more than 64 bits.
      changed(7, new Uint8Array(9).fill(1)),
      changed(8, new Uint8Array(9).fill(1)),
      changed(9, new Uint8Array(9).fill(1)),
    ]
    for (const values of refused) {
      assert.throws(() => qrl.QRLBlockHeader.fromRaw(values))
      assert.throws(() => qrl.QRLBlockHeader.fromSerialized(RLP.encode(values as never)))
    }

    // The number and the base fee are of any size.
    const read = qrl.QRLBlockHeader.fromRaw(
      changed(6, new Uint8Array(9).fill(1)).map((field, index) =>
        index === 12 ? new Uint8Array(40).fill(1) : field,
      ),
    )
    assert.strictEqual(read.number, 0x010101010101010101n)
    assert.strictEqual(read.baseFee, BigInt(`0x${'01'.repeat(40)}`))
  })

  it('holds the gas and the time to 64 bits as go-qrl does', () => {
    // go-qrl has the gas limit, the gas used and the time of a header as
    // 64-bit integers, and the number and the base fee as big ones.
    const max = (1n << 64n) - 1n
    for (const field of ['gasLimit', 'gasUsed', 'timestamp'] as const) {
      assert.strictEqual(new qrl.QRLBlockHeader({ [field]: max })[field], max)
      assert.throws(() => new qrl.QRLBlockHeader({ [field]: max + 1n }), field)
    }
    for (const field of ['number', 'baseFee'] as const) {
      assert.strictEqual(new qrl.QRLBlockHeader({ [field]: max + 1n })[field], max + 1n)
    }
  })

  it('defensively copies byte fields from constructor inputs', () => {
    const parentHash = new Uint8Array(64).fill(1)
    const transactionsRoot = new Uint8Array(64).fill(2)
    const receiptsRoot = new Uint8Array(64).fill(3)
    const stateRoot = new Uint8Array(64).fill(4)
    const logsBloom = new Uint8Array(qrl.QRL_LOGS_BLOOM_BYTES).fill(5)
    const random = new Uint8Array(64).fill(6)
    const extraData = new Uint8Array([7, 8])
    const withdrawalsRoot = new Uint8Array(64).fill(9)
    const header = new qrl.QRLBlockHeader({
      parentHash,
      transactionsRoot,
      receiptsRoot,
      stateRoot,
      logsBloom,
      random,
      extraData,
      withdrawalsRoot,
    })

    parentHash.fill(99)
    transactionsRoot.fill(99)
    receiptsRoot.fill(99)
    stateRoot.fill(99)
    logsBloom.fill(99)
    random.fill(99)
    extraData.fill(99)
    withdrawalsRoot.fill(99)

    assert.strictEqual(header.parentHash[0], 1)
    assert.strictEqual(header.transactionsRoot[0], 2)
    assert.strictEqual(header.receiptsRoot[0], 3)
    assert.strictEqual(header.stateRoot[0], 4)
    assert.strictEqual(header.logsBloom[0], 5)
    assert.strictEqual(header.random[0], 6)
    assert.strictEqual(header.extraData[0], 7)
    assert.strictEqual(header.withdrawalsRoot[0], 9)
  })
})
