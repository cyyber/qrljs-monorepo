import { MerklePatriciaTrie } from '@theqrl/mpt'
import { RLP } from '@theqrl/rlp'
import { qrl as txQrl } from '@theqrl/tx'
import { bytesToHex, concatBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function tx(): txQrl.QRLDynamicFeeTransaction {
  return new txQrl.QRLDynamicFeeTransaction({
    chainId: 1n,
    nonce: 0n,
    gasTipCap: 0n,
    gasFeeCap: 0n,
    gasLimit: 100n,
    to: address(1),
  })
}

function receipt(): qrl.QRLReceipt {
  return new qrl.QRLReceipt({
    txHash: new Uint8Array(64).fill(1),
    from: address(2),
    to: address(3),
    status: 1,
    gasUsed: 4n,
    cumulativeGasUsed: 4n,
  })
}

describe('QRLBlock', () => {
  it('creates an empty local block', () => {
    const block = new qrl.QRLBlock()

    assert.strictEqual(block.transactions.length, 0)
    assert.strictEqual(block.receipts.length, 0)
    assert.strictEqual(block.hash().length, 64)
    assert.strictEqual(block.toJSON().transactions.length, 0)
    assert.strictEqual(block.withdrawals.length, 0)
    assert.deepEqual(block.toJSON().withdrawals, [])
  })

  it('contains the withdrawals of the block', () => {
    const withdrawal = new qrl.QRLWithdrawal({
      index: 5n,
      validatorIndex: 6n,
      address: address(7),
      amount: 8n,
    })
    const withdrawals = [withdrawal]
    const block = new qrl.QRLBlock({ withdrawals })
    withdrawals.length = 0

    assert.strictEqual(block.withdrawals.length, 1)
    assert.strictEqual(block.withdrawals[0], withdrawal)
    assert.isTrue(Object.isFrozen(block.withdrawals))
    assert.deepEqual(block.toJSON().withdrawals, [
      { index: '0x5', validatorIndex: '0x6', address: address(7).toString(), amount: '0x8' },
    ])
  })

  it('contains QRL transactions and receipts', () => {
    const transaction = tx()
    const blockReceipt = receipt()
    const block = new qrl.QRLBlock({
      header: { number: 2n },
      transactions: [transaction],
      receipts: [blockReceipt],
    })

    assert.strictEqual(block.header.number, 2n)
    assert.strictEqual(block.header.gasUsed, 4n)
    assert.strictEqual(block.transactions[0], transaction)
    assert.strictEqual(block.receipts[0], blockReceipt)
    assert.strictEqual(block.toJSON().transactions[0].to, address(1).toString())
  })

  it('derives QRL transaction and consensus receipt trie roots', async () => {
    const log = new qrl.QRLLog({
      address: address(6),
      topics: [new Uint8Array(64).fill(7)],
      data: new Uint8Array([8, 9]),
    })
    const transactions = [tx()]
    const receipts = [
      new qrl.QRLReceipt({
        txHash: new Uint8Array(64).fill(1),
        from: address(2),
        to: address(3),
        status: 1,
        gasUsed: 4n,
        cumulativeGasUsed: 4n,
        effectiveGasPrice: 99n,
        logs: [log],
      }),
    ]

    const emptyTransactionsRoot = await qrl.genQRLTransactionsRoot([])
    const emptyReceiptsRoot = await qrl.genQRLReceiptsRoot([])
    const transactionsRoot = await qrl.genQRLTransactionsRoot(transactions)
    const receiptsRoot = await qrl.genQRLReceiptsRoot(receipts)
    const includedReceiptsRoot = await qrl.genQRLReceiptsRoot([
      receipts[0].withInclusion({
        blockHash: new Uint8Array(64).fill(9),
        blockNumber: 1n,
        transactionIndex: 0,
      }),
    ])
    const expectedReceiptTrie = new MerklePatriciaTrie()
    await expectedReceiptTrie.put(
      RLP.encode(0),
      concatBytes(
        new Uint8Array([txQrl.QRL_DYNAMIC_FEE_TX_TYPE]),
        RLP.encode([
          new Uint8Array([1]),
          new Uint8Array([4]),
          receipts[0].logsBloom,
          [[log.address.toBytes(), [...log.topics], log.data]],
        ]),
      ),
    )

    assert.notStrictEqual(bytesToHex(transactionsRoot), bytesToHex(emptyTransactionsRoot))
    assert.notStrictEqual(bytesToHex(receiptsRoot), bytesToHex(emptyReceiptsRoot))
    assert.strictEqual(bytesToHex(includedReceiptsRoot), bytesToHex(receiptsRoot))
    assert.strictEqual(bytesToHex(receiptsRoot), bytesToHex(expectedReceiptTrie.root()))

    const block = new qrl.QRLBlock({
      header: { transactionsRoot, receiptsRoot },
      transactions,
      receipts,
    })

    assert.strictEqual(bytesToHex(block.header.transactionsRoot), bytesToHex(transactionsRoot))
    assert.strictEqual(bytesToHex(block.header.receiptsRoot), bytesToHex(receiptsRoot))
  })

  it('matches go-qrl receipt trie roots', async () => {
    // Receipts and their roots from go-qrl's state transition tests
    // (cmd/qrvm/testdata/<n>/exp.json). None of them has logs.
    const cases: Array<{
      name: string
      receipts: Array<{ status: 0 | 1; gasUsed: bigint; cumulativeGasUsed: bigint }>
      receiptsRoot: string
    }> = [
      {
        name: 'testdata/1',
        receipts: [{ status: 1, gasUsed: 21000n, cumulativeGasUsed: 21000n }],
        receiptsRoot: `0x${'51ece6b2a68fbac8cf3b31b1d278f53fd757e37a4fb667ba788ad5d69cee4729'}${'82552ccd3cb815d91be5410d888117821abece487b39ebcff64ac56b546cf94f'}`,
      },
      {
        name: 'testdata/13',
        receipts: [
          { status: 0, gasUsed: 34000n, cumulativeGasUsed: 34000n },
          { status: 0, gasUsed: 34000n, cumulativeGasUsed: 68000n },
        ],
        receiptsRoot: `0x${'2b2d66750c0162059dbd8bc4046732b69f5cb92daa06015596572dce2f37c910'}${'2330eed8632a303e3942246150c8f23c7a2b7f93fa0c40d128f7437358984160'}`,
      },
      {
        name: 'testdata/24',
        receipts: [
          { status: 1, gasUsed: 43105n, cumulativeGasUsed: 43105n },
          { status: 1, gasUsed: 23205n, cumulativeGasUsed: 66310n },
        ],
        receiptsRoot: `0x${'e4ec33a3bf731e7703eb5144215bf42dded3f7cdbd1e5293629c18d705cb37d0'}${'bf146239e021dbed32eaef655db339bf506121ca11c7c577aca8f5c933f076d8'}`,
      },
    ]

    for (const testCase of cases) {
      const receipts = testCase.receipts.map(
        (data) =>
          new qrl.QRLReceipt({
            txHash: new Uint8Array(64),
            from: address(2),
            to: address(3),
            ...data,
          }),
      )
      assert.strictEqual(
        bytesToHex(await qrl.genQRLReceiptsRoot(receipts)),
        testCase.receiptsRoot,
        testCase.name,
      )
    }
    // go-qrl's types.EmptyReceiptsHash.
    assert.strictEqual(
      bytesToHex(await qrl.genQRLReceiptsRoot([])),
      `0x${'a088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc6'}${'29084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e'}`,
    )
  })

  it('aggregates receipt blooms into the generated header', () => {
    const log = new qrl.QRLLog({
      address: address(6),
      topics: [new Uint8Array(64).fill(7)],
    })
    const blockReceipt = receipt().withInclusion({
      blockHash: new Uint8Array(64).fill(8),
      blockNumber: 1n,
      transactionIndex: 0,
    })
    const receiptWithBloom = new qrl.QRLReceipt({
      txHash: blockReceipt.txHash,
      from: blockReceipt.from,
      to: blockReceipt.to,
      status: blockReceipt.status,
      gasUsed: blockReceipt.gasUsed,
      cumulativeGasUsed: blockReceipt.cumulativeGasUsed,
      logs: [log],
    })
    const block = new qrl.QRLBlock({ receipts: [receiptWithBloom] })

    assert.strictEqual(
      bytesToHex(block.header.logsBloom),
      bytesToHex(qrl.createQRLReceiptsBloom([receiptWithBloom])),
    )
    assert.notStrictEqual(
      bytesToHex(block.header.logsBloom),
      bytesToHex(new Uint8Array(qrl.QRL_LOGS_BLOOM_BYTES)),
    )
  })

  it('freezes array membership from external mutation', () => {
    const transactions = [tx()]
    const receipts = [receipt()]
    const block = new qrl.QRLBlock({ transactions, receipts })

    transactions.push(tx())
    receipts.push(receipt())
    assert.throws(() => (block.transactions as txQrl.QRLDynamicFeeTransaction[]).push(tx()))
    assert.throws(() => (block.receipts as qrl.QRLReceipt[]).push(receipt()))

    assert.strictEqual(block.transactions.length, 1)
    assert.strictEqual(block.receipts.length, 1)
  })

  it('changes trie roots when transaction or receipt order changes', async () => {
    const firstTx = tx()
    const secondTx = new txQrl.QRLDynamicFeeTransaction({
      chainId: 1n,
      nonce: 1n,
      gasTipCap: 0n,
      gasFeeCap: 0n,
      gasLimit: 100n,
      to: address(2),
    })
    const firstReceipt = receipt()
    const secondReceipt = new qrl.QRLReceipt({
      txHash: new Uint8Array(64).fill(9),
      from: address(2),
      to: address(3),
      status: 1,
      gasUsed: 4n,
      cumulativeGasUsed: 8n,
    })

    const txRoot = await qrl.genQRLTransactionsRoot([firstTx, secondTx])
    const reversedTxRoot = await qrl.genQRLTransactionsRoot([secondTx, firstTx])
    const receiptRoot = await qrl.genQRLReceiptsRoot([firstReceipt, secondReceipt])
    const reversedReceiptRoot = await qrl.genQRLReceiptsRoot([secondReceipt, firstReceipt])

    assert.notStrictEqual(bytesToHex(txRoot), bytesToHex(reversedTxRoot))
    assert.notStrictEqual(bytesToHex(receiptRoot), bytesToHex(reversedReceiptRoot))
  })
})
