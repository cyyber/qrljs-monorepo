import { keccak_512 } from '@noble/hashes/sha3.js'
import { MerklePatriciaTrie } from '@theqrl/mpt'
import { RLP } from '@theqrl/rlp'
import { qrl as txQrl } from '@theqrl/tx'
import { bytesToHex, concatBytes, hexToBytes, qrl as utilQrl } from '@theqrl/util'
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

// A block of two transactions and two withdrawals, as it was given to go-qrl.
function goBlock(): qrl.QRLBlock {
  const logsBloom = new Uint8Array(qrl.QRL_LOGS_BLOOM_BYTES)
  logsBloom[0] = 0x05
  logsBloom[255] = 0x50
  const transaction = (nonce: string) =>
    txQrl.QRLDynamicFeeTransaction.fromSerialized(
      hexToBytes(
        `0x02f858820539${nonce}0703825208b840${'aa'.repeat(64)}0b83010203c083010000800506`,
      ),
    )
  return new qrl.QRLBlock({
    header: {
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
    },
    transactions: [transaction('02'), transaction('03')],
    withdrawals: [
      new qrl.QRLWithdrawal({ index: 0n, validatorIndex: 0n, address: address(0x11), amount: 0n }),
      new qrl.QRLWithdrawal({
        index: 1n,
        validatorIndex: 7n,
        address: address(0x22),
        amount: 1000000000n,
      }),
    ],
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

  it('serializes a block as go-qrl does', () => {
    // From go-qrl: the length of rlp.EncodeToBytes of the block, which is its
    // Size(), and the Keccak-512 hash of those bytes.
    const block = goBlock()
    const serialized = block.serialize()

    assert.strictEqual(block.size(), 1071)
    assert.strictEqual(serialized.length, 1071)
    assert.strictEqual(
      bytesToHex(keccak_512(serialized)),
      `0x${'6321248c1c82ed601d50bf41864c84d13895cd3e990ae2e16f84083b98603890'}${'f22487e1ca5257dba88bf45714313294e1945f7351e5f8d925b1246425397dbf'}`,
    )
    // Without transactions and withdrawals, and with the receipts it has not.
    assert.strictEqual(new qrl.QRLBlock({ header: block.header }).size(), 737)
    assert.strictEqual(
      new qrl.QRLBlock({ header: block.header, receipts: [receipt()] }).size(),
      737,
    )
  })

  it('reads a block back from its bytes', () => {
    const block = goBlock()
    const read = qrl.QRLBlock.fromSerialized(block.serialize())

    assert.deepEqual(read.serialize(), block.serialize())
    assert.deepEqual(read.hash(), block.hash())
    assert.deepEqual(read.header.toJSON(), block.header.toJSON())
    assert.deepEqual(
      read.transactions.map((transaction) => bytesToHex(transaction.hash())),
      block.transactions.map((transaction) => bytesToHex(transaction.hash())),
    )
    assert.deepEqual(
      read.withdrawals.map((withdrawal) => withdrawal.toJSON()),
      block.withdrawals.map((withdrawal) => withdrawal.toJSON()),
    )
    assert.strictEqual(read.receipts.length, 0)
  })

  it('reads only what go-qrl reads as a block', () => {
    const [header, transactions, withdrawals] = goBlock().raw()
    const refused: unknown[] = [
      // Not a header, transactions and withdrawals.
      [header, transactions],
      [header, transactions, withdrawals, []],
      [header, transactions, new Uint8Array(0)],
      [header, new Uint8Array(0), withdrawals],
      [new Uint8Array(0), transactions, withdrawals],
      // A transaction that is not the bytes of one.
      [header, [[new Uint8Array([2])]], withdrawals],
      [header, [new Uint8Array(0)], withdrawals],
      [header, [new Uint8Array([2])], withdrawals],
      // A withdrawal that is not the fields of one.
      [header, transactions, [new Uint8Array([1])]],
      [header, transactions, [[]]],
    ]
    for (const values of refused) {
      assert.throws(() => qrl.QRLBlock.fromRaw(values))
      assert.throws(() => qrl.QRLBlock.fromSerialized(RLP.encode(values as never)))
    }
    assert.throws(() => qrl.QRLBlock.fromSerialized(new Uint8Array(0)))
    assert.throws(() =>
      qrl.QRLBlock.fromSerialized(concatBytes(goBlock().serialize(), new Uint8Array([0]))),
    )

    assert.strictEqual(qrl.QRLBlock.fromRaw([header, [], []]).size(), 737)
  })

  it('checks the transactions and the withdrawals against the header', async () => {
    const { transactions, withdrawals } = goBlock()
    const transactionsRoot = await qrl.genQRLTransactionsRoot(transactions)
    const withdrawalsRoot = await qrl.genQRLWithdrawalsRoot(withdrawals)
    const other = new Uint8Array(64).fill(9)
    const refusal = async (data: qrl.QRLBlockData): Promise<string> => {
      try {
        await new qrl.QRLBlock(data).validateData()
      } catch (error) {
        assert.instanceOf(error, qrl.QRLBlockValidationError)
        return (error as qrl.QRLBlockValidationError).code
      }
      return ''
    }
    const header = { transactionsRoot, withdrawalsRoot }
    const body = { transactions: [...transactions], withdrawals: [...withdrawals] }

    assert.strictEqual(await refusal({ header, ...body }), '')
    assert.strictEqual(await refusal({}), '')
    assert.strictEqual(
      await refusal({ header: { ...header, transactionsRoot: other }, ...body }),
      'TRANSACTIONS_ROOT_MISMATCH',
    )
    assert.strictEqual(
      await refusal({ header, ...body, transactions: [...transactions].reverse() }),
      'TRANSACTIONS_ROOT_MISMATCH',
    )
    assert.strictEqual(
      await refusal({ header, ...body, transactions: transactions.slice(0, 1) }),
      'TRANSACTIONS_ROOT_MISMATCH',
    )
    assert.strictEqual(
      await refusal({ header: { ...header, withdrawalsRoot: other }, ...body }),
      'WITHDRAWALS_ROOT_MISMATCH',
    )
    assert.strictEqual(
      await refusal({ header, ...body, withdrawals: [] }),
      'WITHDRAWALS_ROOT_MISMATCH',
    )
    // go-qrl looks at the transactions first.
    assert.strictEqual(
      await refusal({ header: { transactionsRoot: other, withdrawalsRoot: other }, ...body }),
      'TRANSACTIONS_ROOT_MISMATCH',
    )
  })

  it('refuses a block above the largest size of go-qrl', async () => {
    // go-qrl's params.MaxBlockSize, of the RLP of a block.
    assert.strictEqual(qrl.QRL_MAX_BLOCK_SIZE, 7864320)

    const sized = (dataLength: number): qrl.QRLBlock =>
      new qrl.QRLBlock({
        transactions: [
          new txQrl.QRLDynamicFeeTransaction({
            chainId: 1n,
            nonce: 0n,
            gasTipCap: 0n,
            gasFeeCap: 0n,
            gasLimit: 100n,
            to: address(1),
            data: new Uint8Array(dataLength),
          }),
        ],
      })
    const refusal = async (block: qrl.QRLBlock): Promise<string> => {
      try {
        await block.validateData()
      } catch (error) {
        return (error as qrl.QRLBlockValidationError).code
      }
      return ''
    }
    const dataLength = 2 * qrl.QRL_MAX_BLOCK_SIZE - sized(qrl.QRL_MAX_BLOCK_SIZE).size()
    const largest = sized(dataLength)

    assert.strictEqual(largest.size(), qrl.QRL_MAX_BLOCK_SIZE)
    // Of the largest size, it is refused for the root its header has not.
    assert.strictEqual(await refusal(largest), 'TRANSACTIONS_ROOT_MISMATCH')
    assert.strictEqual(
      await refusal(
        new qrl.QRLBlock({
          header: { transactionsRoot: await qrl.genQRLTransactionsRoot(largest.transactions) },
          transactions: [...largest.transactions],
        }),
      ),
      '',
    )
    assert.strictEqual(sized(dataLength + 1).size(), qrl.QRL_MAX_BLOCK_SIZE + 1)
    assert.strictEqual(await refusal(sized(dataLength + 1)), 'BLOCK_OVERSIZED')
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
