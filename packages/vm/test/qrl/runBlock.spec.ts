import { qrl as blockQrl } from '@theqrl/block'
import { qrl as chainQrl } from '@theqrl/blockchain'
import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { bytesToHex, hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

const QUANTA = 10n ** 18n
const ALICE = address(0x01)
const BOB = address(0x02)
const WITHDRAWN = address(0x0b)
const LOGGING = address(0x0c)
const EMPTY = address(0x0e)
const FAILING = address(0x0f)
const COINBASE = address(0xc0)
const PARENT_HASH = new Uint8Array(64).fill(0x44)

// A block and the state of its parent, with what go-qrl makes of them: its
// state transition was given the same accounts, the same four messages and
// the same two withdrawals, in a block with this header.
//
// The state has two accounts with a quanta each, a contract that stores its
// caller, the number of the block and the hash of the block before, and logs
// the time, a contract that fails, and an empty account.
async function parentState(): Promise<stateQrl.QRLStateManager> {
  const stateManager = new stateQrl.QRLStateManager()
  await stateManager.setBalance(ALICE, QUANTA)
  await stateManager.setBalance(BOB, QUANTA)
  await stateManager.putCode(
    LOGGING,
    hexToBytes('0x335f55436001556001430340600255425f523360405fc100'),
  )
  await stateManager.putCode(FAILING, new Uint8Array([0xfe]))
  await stateManager.putAccount(EMPTY, new stateQrl.QRLAccount())
  return stateManager
}
const STATE_ROOT_BEFORE = `0x${'6a11d8c10122c12eeb2eead76724da93c886232f8225d7a5a42dc3d7f8f9f1a8'}${'30334441711ea00d292712b8fb522072e008d1b8d4bade79de05f6b9abb24f1a'}`

const SENDERS = [ALICE, BOB, ALICE, ALICE]
function transactions(): txQrl.QRLDynamicFeeTransaction[] {
  const tx = (data: Partial<txQrl.QRLDynamicFeeTxData>) =>
    new txQrl.QRLDynamicFeeTransaction({
      chainId: 1n,
      nonce: 0n,
      gasTipCap: 2n,
      gasFeeCap: 100n,
      gasLimit: 100000n,
      ...data,
    })
  return [
    // A transfer, a call that logs, a call that fails, and a creation.
    tx({ to: BOB, value: 1000n, gasLimit: 21000n }),
    tx({ to: LOGGING, value: 5n, gasTipCap: 3n }),
    tx({ nonce: 1n, to: FAILING, gasLimit: 50000n, gasFeeCap: 50n, gasTipCap: 1n }),
    tx({ nonce: 2n, data: hexToBytes('0x60015f5500') }),
  ]
}
function withdrawals(): blockQrl.QRLWithdrawal[] {
  return [
    new blockQrl.QRLWithdrawal({ index: 3n, validatorIndex: 9n, address: WITHDRAWN, amount: 2n }),
    new blockQrl.QRLWithdrawal({ index: 4n, validatorIndex: 9n, address: EMPTY, amount: 0n }),
  ]
}

// What go-qrl has after the block.
const GAS_USED = [21000n, 88619n, 50000n, 75175n]
const BLOCK_GAS_USED = 234794n
const RECEIPTS_ROOT = `0x${'8a35820a7b23eabca5f06d964f3239062e498e2cb09906a503df564f30c835e4'}${'26ed495a833cd66fe0db7a501e2472aa77b1483ad0ac280b148732dae829465e'}`
const WITHDRAWALS_ROOT = `0x${'441b54be8bfc1fd09d945c3cfdad939237fd2a0c11a13b2ce5f1187dfd763001'}${'bc5ef6f91bbdca55a58f0533e44f5d5327e0c3f8669d93b7d5b9f12d6931ca55'}`
const STATE_ROOT = `0x${'64d60954c8603e25f9035e1d231b5ec6cf488e04b3b8bbba051469eebdb009dc'}${'9763632805a8c751503b124748eac578bbb296b89cc6ae467c51b4f159eb9822'}`
function logsBloom(): Uint8Array {
  const bloom = new Uint8Array(256)
  for (const [index, value] of [
    [87, 64],
    [151, 16],
    [152, 2],
    [164, 1],
    [202, 4],
    [207, 2],
  ]) {
    bloom[index] = value
  }
  return bloom
}

async function goBlock(header: blockQrl.QRLBlockHeaderData = {}): Promise<blockQrl.QRLBlock> {
  return new blockQrl.QRLBlock({
    header: {
      parentHash: PARENT_HASH,
      coinbase: COINBASE,
      number: 5n,
      gasLimit: 300000n,
      timestamp: 1000n,
      baseFee: 7n,
      random: new Uint8Array(64).fill(0x77),
      gasUsed: BLOCK_GAS_USED,
      logsBloom: logsBloom(),
      receiptsRoot: hexToBytes(RECEIPTS_ROOT),
      stateRoot: hexToBytes(STATE_ROOT),
      transactionsRoot: await blockQrl.genQRLTransactionsRoot(transactions()),
      withdrawalsRoot: hexToBytes(WITHDRAWALS_ROOT),
      ...header,
    },
    transactions: transactions(),
    withdrawals: withdrawals(),
  })
}

// The parent of the block go-qrl was given is not at hand, so its header is
// not checked against one.
const UNCHECKED = { chainId: 1n, senders: SENDERS, skipHeaderValidation: true }

async function refusal(action: () => Promise<unknown>): Promise<qrl.QRLRunBlockError> {
  try {
    await action()
  } catch (error) {
    return error as qrl.QRLRunBlockError
  }
  return assert.fail('Expected the block to be refused')
}

describe('runQRLBlock', () => {
  it('runs a block as go-qrl does', async () => {
    const stateManager = await parentState()
    assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT_BEFORE)

    const block = await goBlock()
    const result = await qrl.runQRLBlock({ block, stateManager, ...UNCHECKED })

    assert.deepEqual(
      result.results.map((txResult) => txResult.gasUsed),
      GAS_USED,
    )
    assert.deepEqual(
      result.receipts.map((receipt) => receipt.status),
      [1, 1, 0, 1],
    )
    assert.deepEqual(
      result.receipts.map((receipt) => receipt.cumulativeGasUsed),
      [21000n, 109619n, 159619n, 234794n],
    )
    assert.strictEqual(result.gasUsed, BLOCK_GAS_USED)
    assert.deepEqual(result.logsBloom, logsBloom())
    assert.strictEqual(bytesToHex(result.receiptsRoot), RECEIPTS_ROOT)
    assert.strictEqual(bytesToHex(result.stateRoot), STATE_ROOT)
    assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT)

    // The balances go-qrl has: the fees are paid, the tips are with the
    // coinbase, and the withdrawal of 2 Shor is 2000000000.
    assert.strictEqual(await stateManager.getBalance(ALICE), 999999999998733425n)
    assert.strictEqual(await stateManager.getBalance(BOB), 999999999999114805n)
    assert.strictEqual(await stateManager.getBalance(COINBASE), 508207n)
    assert.strictEqual(await stateManager.getBalance(WITHDRAWN), 2000000000n)
    assert.strictEqual(await stateManager.getBalance(LOGGING), 5n)
    // The withdrawal of nothing touched the empty account, which is dropped.
    assert.isFalse(await stateManager.accountExists(EMPTY))
    // BLOCKHASH of the block before is the parent hash of the header.
    const slot = new Uint8Array(64)
    slot[63] = 2
    assert.deepEqual(await stateManager.getStorage(LOGGING, slot), PARENT_HASH)

    // The receipts are placed in the block.
    for (const [index, receipt] of result.receipts.entries()) {
      assert.deepEqual(receipt.blockHash, block.hash())
      assert.strictEqual(receipt.blockNumber, 5n)
      assert.strictEqual(receipt.transactionIndex, index)
      assert.deepEqual(receipt.txHash, block.transactions[index].hash())
    }
    assert.strictEqual(result.receipts[1].logs.length, 1)
    assert.strictEqual(result.receipts[1].logs[0].toJSON().logIndex, '0x0')
    assert.isTrue(
      result.receipts[3].createdAddress?.equals(qrl.createQRLContractAddress(ALICE, 2n)),
    )
  })

  it('gives the result of a block that is being built', async () => {
    const stateManager = await parentState()
    const block = new blockQrl.QRLBlock({
      header: {
        parentHash: PARENT_HASH,
        coinbase: COINBASE,
        number: 5n,
        gasLimit: 300000n,
        timestamp: 1000n,
        baseFee: 7n,
        random: new Uint8Array(64).fill(0x77),
      },
      transactions: transactions(),
      withdrawals: withdrawals(),
    })

    // Its header has neither the roots of its body nor its result.
    const error = await refusal(() => qrl.runQRLBlock({ block, stateManager, ...UNCHECKED }))
    assert.strictEqual(error.code, 'TRANSACTIONS_ROOT_MISMATCH')

    const result = await qrl.runQRLBlock({
      block,
      stateManager,
      chainId: 1n,
      senders: SENDERS,
      skipBlockValidation: true,
      generate: true,
    })
    assert.strictEqual(result.gasUsed, BLOCK_GAS_USED)
    assert.deepEqual(result.logsBloom, logsBloom())
    assert.strictEqual(bytesToHex(result.receiptsRoot), RECEIPTS_ROOT)
    assert.strictEqual(bytesToHex(result.stateRoot), STATE_ROOT)
  })

  it('refuses a block whose header has not its result, in the order of go-qrl', async () => {
    const other = new Uint8Array(64).fill(9)
    const wrong = {
      gasUsed: BLOCK_GAS_USED - 1n,
      logsBloom: new Uint8Array(256),
      receiptsRoot: other,
      stateRoot: other,
    }
    const order: Array<[keyof typeof wrong, string]> = [
      ['gasUsed', 'INVALID_GAS_USED'],
      ['logsBloom', 'INVALID_BLOOM'],
      ['receiptsRoot', 'INVALID_RECEIPTS_ROOT'],
      ['stateRoot', 'INVALID_STATE_ROOT'],
    ]
    for (let first = 0; first < order.length; first++) {
      // This one and every one after it is wrong: the first is given.
      const header: blockQrl.QRLBlockHeaderData = {}
      for (const [field] of order.slice(first)) {
        Object.assign(header, { [field]: wrong[field] })
      }
      const stateManager = await parentState()
      const block = await goBlock(header)
      const error = await refusal(() => qrl.runQRLBlock({ block, stateManager, ...UNCHECKED }))

      assert.instanceOf(error, qrl.QRLRunBlockError)
      assert.strictEqual(error.code, order[first][1])
      // A block that is refused leaves the state as it was.
      assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT_BEFORE)
      assert.isTrue(await stateManager.accountExists(EMPTY))
      assert.strictEqual(await stateManager.getNonce(ALICE), 0n)
    }
  })

  it('refuses a block with a transaction go-qrl does not apply', async () => {
    // The last transaction has a gas limit of 100000, and the three before it
    // use 159619: it fits in a block of 259619 and in none below.
    const fits = await parentState()
    const fitting = await qrl.runQRLBlock({
      block: await goBlock({ gasLimit: 259619n }),
      stateManager: fits,
      ...UNCHECKED,
    })
    assert.strictEqual(fitting.gasUsed, BLOCK_GAS_USED)

    const stateManager = await parentState()
    const full = await refusal(async () =>
      qrl.runQRLBlock({
        block: await goBlock({ gasLimit: 259618n }),
        stateManager,
        ...UNCHECKED,
      }),
    )
    assert.strictEqual(full.code, 'INVALID_TRANSACTION')
    assert.strictEqual(full.txIndex, 3)
    assert.strictEqual((full.cause as qrl.QRLRunTxError).code, 'GAS_LIMIT_REACHED')
    assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT_BEFORE)

    // A transaction of another sender than it is of has not its nonce.
    const swapped = await refusal(async () =>
      qrl.runQRLBlock({
        block: await goBlock(),
        stateManager,
        ...UNCHECKED,
        senders: [ALICE, ALICE, BOB, ALICE],
      }),
    )
    assert.strictEqual(swapped.code, 'INVALID_TRANSACTION')
    assert.strictEqual(swapped.txIndex, 1)
    assert.strictEqual((swapped.cause as qrl.QRLRunTxError).code, 'NONCE_TOO_LOW')

    const otherChain = await refusal(async () =>
      qrl.runQRLBlock({ block: await goBlock(), stateManager, ...UNCHECKED, chainId: 2n }),
    )
    assert.strictEqual(otherChain.txIndex, 0)
    assert.strictEqual((otherChain.cause as qrl.QRLRunTxError).code, 'WRONG_CHAIN_ID')

    const unsigned = await refusal(async () =>
      qrl.runQRLBlock({ block: await goBlock(), stateManager, ...UNCHECKED, senders: undefined }),
    )
    // Without senders, each is derived from the signature of its transaction:
    // these have none.
    assert.strictEqual(unsigned.txIndex, 0)
    assert.strictEqual((unsigned.cause as qrl.QRLRunTxError).code, 'INVALID_SENDER')

    const short = await refusal(async () =>
      qrl.runQRLBlock({
        block: await goBlock(),
        stateManager,
        ...UNCHECKED,
        senders: SENDERS.slice(1),
      }),
    )
    assert.strictEqual(short.code, 'SENDERS_MISMATCH')
    assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT_BEFORE)
  })

  it('checks the header against its parent and the body against the header first', async () => {
    const stateManager = await parentState()
    const parent = new blockQrl.QRLBlockHeader({
      number: 4n,
      timestamp: 999n,
      gasLimit: 1000000n,
      gasUsed: 500000n,
      baseFee: 7n,
    })
    const run = (block: blockQrl.QRLBlock, options: Partial<qrl.QRLRunBlockOptions> = {}) =>
      qrl.runQRLBlock({ block, stateManager, chainId: 1n, senders: SENDERS, parent, ...options })
    const code = async (action: () => Promise<unknown>): Promise<string> =>
      (await refusal(action)).code

    // The block is not of this parent, and has not its result either.
    const stranger = await goBlock({ stateRoot: new Uint8Array(64) })
    assert.strictEqual(await code(() => run(stranger)), 'UNKNOWN_ANCESTOR')
    // Without a parent, and without a blockchain to find it, the header
    // cannot be checked: the block is refused, unless the check is left out.
    assert.strictEqual(
      await code(() => run(stranger, { parent: undefined })),
      'CANNOT_VALIDATE_HEADER',
    )
    assert.strictEqual(
      await code(() => run(stranger, { parent: undefined, skipHeaderValidation: true })),
      'INVALID_STATE_ROOT',
    )
    assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT_BEFORE)

    const child = { parentHash: parent.hash() }
    assert.strictEqual(
      await code(async () => run(await goBlock({ ...child, timestamp: 999n }))),
      'INVALID_TIMESTAMP',
    )
    assert.strictEqual(
      await code(async () => run(await goBlock({ ...child, baseFee: 8n }))),
      'INVALID_BASE_FEE',
    )
    assert.strictEqual(
      await code(async () =>
        run(await goBlock({ ...child, baseFee: 8n, transactionsRoot: new Uint8Array(64) })),
      ),
      'INVALID_BASE_FEE',
    )
    assert.strictEqual(
      await code(async () => run(await goBlock({ ...child, withdrawalsRoot: new Uint8Array(64) }))),
      'WITHDRAWALS_ROOT_MISMATCH',
    )
    assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT_BEFORE)

    // Of this parent, the block is run: the hash of the block before is then
    // another, and so is the state root.
    const result = await run(await goBlock(child), { generate: true })
    assert.strictEqual(result.gasUsed, BLOCK_GAS_USED)
    assert.strictEqual(bytesToHex(result.receiptsRoot), RECEIPTS_ROOT)
    assert.notStrictEqual(bytesToHex(result.stateRoot), STATE_ROOT)
  })

  it('runs a block on the state of a QRLVM', async () => {
    const stateManager = await parentState()
    const vm = new qrl.QRLVM({ stateManager, context: { chainId: 1n } })

    const unchecked = { senders: SENDERS, skipHeaderValidation: true }
    const result = await vm.runBlock({ block: await goBlock(), ...unchecked })
    assert.strictEqual(bytesToHex(result.stateRoot), STATE_ROOT)

    const other = new qrl.QRLVM({ stateManager: await parentState(), context: { chainId: 2n } })
    const error = await refusal(async () =>
      other.runBlock({ block: await goBlock(), ...unchecked }),
    )
    assert.strictEqual((error.cause as qrl.QRLRunTxError).code, 'WRONG_CHAIN_ID')
    const given = await other.runBlock({ block: await goBlock(), ...unchecked, chainId: 1n })
    assert.strictEqual(bytesToHex(given.stateRoot), STATE_ROOT)

    // A VM without a blockchain cannot check a header on its own.
    const unable = await refusal(async () =>
      other.runBlock({ block: await goBlock(), senders: SENDERS, chainId: 1n }),
    )
    assert.strictEqual(unable.code, 'CANNOT_VALIDATE_HEADER')
  })

  it('checks the header of a block through the blockchain', async () => {
    const stateManager = await parentState()
    const genesisBlock = new blockQrl.QRLBlock({
      header: { number: 4n, timestamp: 999n, gasLimit: 1000000n, gasUsed: 500000n, baseFee: 7n },
    })
    const blockchain = new chainQrl.QRLBlockchain({ genesisBlock })
    const run = (block: blockQrl.QRLBlock, options: Partial<qrl.QRLRunBlockOptions> = {}) =>
      qrl.runQRLBlock({
        block,
        stateManager,
        chainId: 1n,
        senders: SENDERS,
        blockchain,
        ...options,
      })
    const code = async (action: () => Promise<unknown>): Promise<string> =>
      (await refusal(action)).code

    // The blockchain finds the parent of the block, or does not have it.
    assert.strictEqual(await code(async () => run(await goBlock())), 'UNKNOWN_ANCESTOR')
    const child = { parentHash: genesisBlock.hash() }
    assert.strictEqual(
      await code(async () => run(await goBlock({ ...child, timestamp: 999n }))),
      'INVALID_TIMESTAMP',
    )
    assert.strictEqual(
      await code(async () => run(await goBlock({ ...child, number: 6n }))),
      'INVALID_NUMBER',
    )
    assert.strictEqual(
      await code(async () =>
        run(await goBlock({ ...child, transactionsRoot: new Uint8Array(64) })),
      ),
      'TRANSACTIONS_ROOT_MISMATCH',
    )
    assert.strictEqual(bytesToHex(await stateManager.getStateRoot()), STATE_ROOT_BEFORE)
    const result = await run(await goBlock(child), { generate: true })
    assert.strictEqual(result.gasUsed, BLOCK_GAS_USED)

    // A VM checks the blocks it runs through its blockchain.
    const vm = new qrl.QRLVM({
      stateManager: await parentState(),
      blockchain,
      context: { chainId: 1n },
    })
    assert.strictEqual(
      await code(async () => vm.runBlock({ block: await goBlock(), senders: SENDERS })),
      'UNKNOWN_ANCESTOR',
    )
    const viaVm = await vm.runBlock({
      block: await goBlock(child),
      senders: SENDERS,
      generate: true,
    })
    assert.deepEqual(viaVm.stateRoot, result.stateRoot)
  })

  it('answers BLOCKHASH with the hashes of the blocks before the block on its chain', async () => {
    // A contract that stores the hash of the block two before the one it runs in.
    const contract = address(0x0d)
    const stateManager = new stateQrl.QRLStateManager()
    await stateManager.setBalance(ALICE, QUANTA)
    await stateManager.putCode(contract, hexToBytes('0x60024303405f5500'))

    const blockchain = await chainQrl.createQRLBlockchain({
      genesis: { gasLimit: 1_000_000n, baseFee: 7n },
    })
    const child = (
      parent: blockQrl.QRLBlock,
      extra: number,
      transactions: txQrl.QRLDynamicFeeTransaction[] = [],
      transactionsRoot?: Uint8Array,
    ) =>
      new blockQrl.QRLBlock({
        header: {
          parentHash: parent.hash(),
          number: parent.header.number + 1n,
          gasLimit: parent.header.gasLimit,
          timestamp: parent.header.timestamp + 1n,
          baseFee: parent.header.calcNextBaseFee(),
          extraData: new Uint8Array([extra]),
          stateRoot: parent.header.stateRoot,
          transactionsRoot,
        },
        transactions,
      })
    // Two chains on the genesis: a1 a2, and b1, which is taken last and is
    // the head.
    const a1 = child(blockchain.genesisBlock, 1)
    const a2 = child(a1, 1)
    const b1 = child(blockchain.genesisBlock, 2)
    await blockchain.putBlocks([a1, a2])
    await blockchain.putBlock(b1)
    assert.deepEqual(await blockchain.safeNumberToHash(1n), b1.hash())

    const call = new txQrl.QRLDynamicFeeTransaction({
      chainId: 1n,
      nonce: 0n,
      gasTipCap: 0n,
      gasFeeCap: 100n,
      gasLimit: 100000n,
      to: contract,
    })
    const a3 = child(a2, 1, [call], await blockQrl.genQRLTransactionsRoot([call]))
    const options = { block: a3, chainId: 1n, senders: [ALICE], blockchain, generate: true }
    const slot = new Uint8Array(64)

    // In a block on a2, the block two before is a1, not b1.
    const given = stateManager.shallowCopy()
    await qrl.runQRLBlock({ ...options, stateManager })
    assert.deepEqual(await stateManager.getStorage(contract, slot), a1.hash())

    // A hash that is given is the one BLOCKHASH answers with.
    const other = new Uint8Array(64).fill(9)
    await qrl.runQRLBlock({
      ...options,
      stateManager: given,
      blockHashes: new Map([[1n, other]]),
    })
    assert.deepEqual(await given.getStorage(contract, slot), other)
  })
})
