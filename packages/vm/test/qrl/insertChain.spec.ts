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

// Blocks that pay withdrawals, on two chains of one genesis, as they were
// given to go-qrl: a1 a2 a3, and b1 b2. The state roots and the hashes are
// those go-qrl has for them.
const ROOTS = {
  a1: `0x${'67daf4b55440577b7b3746b018af16b3c6e76baa33f961f30144784542f62935'}${'c7614c4e0554ad52b0fb46fb576058e1b4632f14c364b9afd91efc89fe1c69e0'}`,
  a2: `0x${'7479243270b500ce66d3b9057e72178998e53132fb2c9a6f1c9212fa74f8e499'}${'559b3c57bf663e3707f1294f42f57871a980313bab5f47409afa2cdff295fcfa'}`,
  a3: `0x${'ca613c5f861bfdfd944332b9f9b9ce276c7248b5dff90364e2ec5f4fef6b46dc'}${'2ac7d0db6c59ef850bb4e5210e2e3aacd957ec96f3250938d70242b1946a6cb4'}`,
  b: `0x${'5e2a13a93372d6ef241931e1743ec84e5d6ababb862630e65899f4a068af78e5'}${'9cb5bcaeef1b530fa2f95125a96bed6d4f213c4083b4976c1e0864acbd101f6e'}`,
} as const
const A3_HASH = `0x${'0a17513bd21624861a7828f03683c96ec54ed40fd552159009880d6f900ff884'}${'785425bcc438e98f0231192c63d334a56d1bdc1ffaabef4e991e998a72aee2a1'}`
const B2_HASH = `0x${'92a6c8210fa00970b64ebeacd029f0b5e062e2c6bc411cf0e43545de22e601fc'}${'6e8fb10f3f92ed812bc9cd4c547f9ab68ece9e0fca2524db0ded8e3e8c076b61'}`

const ALLOC = { [address(0x01).toString()]: { balance: 5n } }

async function child(
  parent: blockQrl.QRLBlock,
  extra: string,
  seconds: bigint,
  stateRoot: string,
  ...paid: Array<[index: bigint, validatorIndex: bigint, to: number, amount: bigint]>
): Promise<blockQrl.QRLBlock> {
  const withdrawals = paid.map(
    ([index, validatorIndex, to, amount]) =>
      new blockQrl.QRLWithdrawal({ index, validatorIndex, address: address(to), amount }),
  )
  return new blockQrl.QRLBlock({
    header: {
      parentHash: parent.hash(),
      number: parent.header.number + 1n,
      gasLimit: parent.header.gasLimit,
      timestamp: parent.header.timestamp + seconds,
      extraData: new TextEncoder().encode(extra),
      baseFee: parent.header.calcNextBaseFee(),
      stateRoot: hexToBytes(stateRoot as `0x${string}`),
      withdrawalsRoot: await blockQrl.genQRLWithdrawalsRoot(withdrawals),
    },
    withdrawals,
  })
}

async function setup(stateOptions: stateQrl.QRLStateManagerOptions = {}) {
  const blockchain = await chainQrl.createQRLBlockchain({
    genesis: {
      timestamp: 1000n,
      extraData: new TextEncoder().encode('qrl'),
      gasLimit: 10_000_000n,
      baseFee: 1_000_000_000n,
      alloc: ALLOC,
    },
  })
  const stateManager = new stateQrl.QRLStateManager(stateOptions)
  await stateManager.applyGenesisState(ALLOC)
  const vm = new qrl.QRLVM({ stateManager, blockchain, context: { chainId: 1n } })

  const genesis = blockchain.genesisBlock
  const a1 = await child(genesis, 'a', 10n, ROOTS.a1, [0n, 1n, 0x0a, 3n])
  const a2 = await child(a1, 'a', 10n, ROOTS.a2, [1n, 1n, 0x0a, 4n])
  const a3 = await child(a2, 'a', 10n, ROOTS.a3, [2n, 1n, 0x0c, 1n])
  const b1 = await child(genesis, 'b', 5n, ROOTS.b, [0n, 2n, 0x0b, 9n])
  const b2 = await child(b1, 'b', 5n, ROOTS.b)
  // As a3, with the state root of the block before it.
  const bad = await child(a2, 'a', 10n, ROOTS.a2, [2n, 1n, 0x0c, 1n])
  const blocks = { genesis, a1, a2, a3, b1, b2 }
  const names = new Map(
    Object.entries(blocks).map(([name, block]) => [bytesToHex(block.hash()), name]),
  )

  // The head, the canonical chain, and the balances of the state: of the
  // three accounts the withdrawals pay.
  async function chain(): Promise<string> {
    const canonical: string[] = []
    for (let number = 0n; number < 5n; number++) {
      const hash = await blockchain.safeNumberToHash(number)
      if (hash !== false) {
        canonical.push(names.get(bytesToHex(hash))!)
      }
    }
    const head = await blockchain.getCanonicalHeadBlock()
    // The state is always that of the head.
    assert.deepEqual(await stateManager.getStateRoot(), head.header.stateRoot)
    const balances = [
      await stateManager.getBalance(address(0x0a)),
      await stateManager.getBalance(address(0x0b)),
      await stateManager.getBalance(address(0x0c)),
    ]
    return `${names.get(bytesToHex(head.hash()))} | ${canonical.join(' ')} | ${balances.join(' ')}`
  }
  return { vm, blockchain, stateManager, ...blocks, bad, chain }
}

async function code(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  } catch (error) {
    return (error as { code: string }).code
  }
  return assert.fail('Expected to be refused')
}

describe('insertQRLChain', () => {
  it('takes blocks into a chain as go-qrl does', async () => {
    const { vm, blockchain, a1, a2, a3, b1, b2, bad, chain } = await setup()
    assert.strictEqual(bytesToHex(a3.hash()), A3_HASH)
    assert.strictEqual(bytesToHex(b2.hash()), B2_HASH)
    assert.strictEqual(await chain(), 'genesis | genesis | 0 0 0')

    // What go-qrl has as its head, its canonical chain and its state after
    // each of these steps.
    const results = await vm.insertChain([a1, a2])
    assert.strictEqual(await chain(), 'a2 | genesis a1 a2 | 7000000000 0 0')
    assert.strictEqual(results.length, 2)
    assert.strictEqual(bytesToHex(results[1]!.stateRoot), ROOTS.a2)

    // A block of another chain is run on the state of its parent, and is the
    // head then.
    await vm.insertChain([b1])
    assert.strictEqual(await chain(), 'b1 | genesis b1 | 0 9000000000 0')

    // A block can be taken without becoming the head.
    await vm.insertChain([b2], { setHead: false })
    assert.strictEqual(await chain(), 'b1 | genesis b1 | 0 9000000000 0')
    assert.isTrue(await blockchain.hasBlock(b2.hash()))

    // A block that does not leave the state its header has is refused, and
    // the chain does not have it.
    assert.strictEqual(await code(() => vm.insertChain([bad])), 'INVALID_STATE_ROOT')
    assert.strictEqual(await chain(), 'b1 | genesis b1 | 0 9000000000 0')
    assert.isFalse(await blockchain.hasBlock(bad.hash()))
    // The blocks before it are taken: a2, which the chain has, is its head again.
    assert.strictEqual(await code(() => vm.insertChain([a2, bad])), 'INVALID_STATE_ROOT')
    assert.strictEqual(await chain(), 'a2 | genesis a1 a2 | 7000000000 0 0')

    await vm.insertChain([a3])
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | 7000000000 0 1000000000')

    // The head is set to a block the chain has, and the state with it.
    await vm.setCanonicalHead(b2.hash())
    assert.strictEqual(await chain(), 'b2 | genesis b1 b2 | 0 9000000000 0')

    // A block the chain has is not run again: on the canonical chain it is
    // left where it is, on a side chain it is the head again.
    assert.deepEqual(await vm.insertChain([b1]), [undefined])
    assert.strictEqual(await chain(), 'b2 | genesis b1 b2 | 0 9000000000 0')
    assert.deepEqual(await vm.insertChain([a1]), [undefined])
    assert.strictEqual(await chain(), 'a1 | genesis a1 | 3000000000 0 0')

    // There is no going back to a block that is not before the head: the
    // blocks after a1 are still there, and are not run again.
    await vm.resetCanonicalHead(1n)
    assert.strictEqual(await chain(), 'a1 | genesis a1 | 3000000000 0 0')
    assert.isTrue(await blockchain.hasBlock(a3.hash()))
    assert.deepEqual(await vm.insertChain([a2, a3]), [undefined, undefined])
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | 7000000000 0 1000000000')

    // Going back drops the blocks after, those of the other chain too, and
    // the state is that of the new head. They are run again when they come.
    await vm.resetCanonicalHead(0n)
    assert.strictEqual(await chain(), 'genesis | genesis | 0 0 0')
    for (const block of [a1, a3, b2]) {
      assert.isFalse(await blockchain.hasBlock(block.hash()))
    }
    assert.strictEqual(await code(() => vm.insertChain([a2])), 'UNKNOWN_ANCESTOR')
    assert.strictEqual(await chain(), 'genesis | genesis | 0 0 0')
    const again = await vm.insertChain([a1, a2, a3])
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | 7000000000 0 1000000000')
    assert.strictEqual(bytesToHex(again[2]!.stateRoot), ROOTS.a3)
  })

  it('refuses what go-qrl refuses, in its order', async () => {
    const { vm, blockchain, genesis, a1, a2, a3, b2, chain } = await setup()

    assert.strictEqual(await code(() => vm.insertChain([a2])), 'UNKNOWN_ANCESTOR')
    assert.strictEqual(await code(() => vm.insertChain([genesis])), 'UNKNOWN_ANCESTOR')
    assert.strictEqual(await code(() => vm.insertChain([a1, a3])), 'NON_CONTIGUOUS_INSERT')
    assert.strictEqual(await code(() => vm.insertChain([a1, b2])), 'NON_CONTIGUOUS_INSERT')
    assert.strictEqual(await code(() => vm.insertChain([a1], { senders: [] })), 'SENDERS_MISMATCH')
    assert.strictEqual(await code(() => vm.setCanonicalHead(new Uint8Array(64))), 'BLOCK_NOT_FOUND')
    assert.strictEqual(await chain(), 'genesis | genesis | 0 0 0')

    // The header before the body, the body before the result.
    const withdrawal = new blockQrl.QRLWithdrawal({
      index: 9n,
      validatorIndex: 9n,
      address: address(0x0d),
      amount: 9n,
    })
    const late = new blockQrl.QRLBlock({
      header: { ...a1.header, timestamp: genesis.header.timestamp, stateRoot: new Uint8Array(64) },
      withdrawals: [withdrawal],
    })
    assert.strictEqual(await code(() => vm.insertChain([late])), 'INVALID_TIMESTAMP')
    const tampered = new blockQrl.QRLBlock({
      header: { ...a1.header, stateRoot: new Uint8Array(64) },
      withdrawals: [withdrawal],
    })
    assert.strictEqual(await code(() => vm.insertChain([tampered])), 'WITHDRAWALS_ROOT_MISMATCH')
    const wrong = new blockQrl.QRLBlock({
      header: { ...a1.header, stateRoot: new Uint8Array(64) },
      withdrawals: [...a1.withdrawals],
    })
    assert.strictEqual(await code(() => vm.insertChain([wrong])), 'INVALID_STATE_ROOT')
    assert.strictEqual(await chain(), 'genesis | genesis | 0 0 0')
    assert.isFalse(await blockchain.hasBlock(wrong.hash()))

    // The blocks before the one that is refused are in the chain.
    assert.strictEqual(
      await code(() => vm.insertChain([a1, a2, new blockQrl.QRLBlock({ header: a3.header })])),
      'WITHDRAWALS_ROOT_MISMATCH',
    )
    assert.strictEqual(await chain(), 'a2 | genesis a1 a2 | 7000000000 0 0')
  })

  it('derives the senders of the transactions of a block from their signatures', async () => {
    // A block with two transfers of the wallet of the seed 01 02 .. 30, as
    // go-qrl built it and took it: the hashes, the roots and the balances
    // are those go-qrl has.
    const wallet = txQrl.QRLMLDSA87Wallet.fromSeed(Uint8Array.from({ length: 48 }, (_, i) => i + 1))
    // go-qrl was asked for deterministic signatures, to have them made again here.
    const deterministic: txQrl.QRLWallet = {
      descriptor: wallet.descriptor,
      publicKey: wallet.publicKey,
      getAddress: () => wallet.getAddress(),
      sign: (digest) => wallet.sign(digest, { deterministic: true }),
    }
    const from = wallet.getAddress()
    const alloc = { [from.toString()]: { balance: 10n ** 18n } }
    const blockchain = await chainQrl.createQRLBlockchain({
      genesis: {
        timestamp: 1000n,
        extraData: new TextEncoder().encode('qrl'),
        gasLimit: 10_000_000n,
        baseFee: 1_000_000_000n,
        alloc,
      },
    })
    const genesis = blockchain.genesisBlock
    assert.strictEqual(
      bytesToHex(genesis.hash()),
      `0x${'c9367be7020ac7cee5c3d41b63398d7395f6dd4cc1cbbcc7e9bba1faa749debd'}${'c7c17803420291c44b9dec9d6e70d4fd529e49827d1d939632c661614975a266'}`,
    )
    const stateManager = new stateQrl.QRLStateManager()
    await stateManager.applyGenesisState(alloc)
    const vm = new qrl.QRLVM({ stateManager, blockchain, context: { chainId: 1n } })

    const signer = txQrl.createQRLTxSigner(1n)
    const transfer = (nonce: bigint, value: bigint) =>
      txQrl.signQRLTx(
        new txQrl.QRLDynamicFeeTransaction({
          chainId: 1n,
          nonce,
          gasTipCap: 2n,
          gasFeeCap: 2_000_000_000n,
          gasLimit: 21000n,
          to: address(0x0d),
          value,
        }),
        signer,
        deterministic,
      )
    const block = async (transactions: txQrl.QRLDynamicFeeTransaction[]) =>
      new blockQrl.QRLBlock({
        header: {
          parentHash: genesis.hash(),
          number: 1n,
          gasLimit: genesis.header.gasLimit,
          gasUsed: 42000n,
          timestamp: genesis.header.timestamp + 10n,
          extraData: new TextEncoder().encode('s'),
          coinbase: address(0x0c),
          baseFee: genesis.header.calcNextBaseFee(),
          stateRoot: hexToBytes(
            `0x${'64091b79eab556315e1730f03034b20d1a34b2b3f78bf85d6f12f34df6befc50'}${'ce181eb28bbad08c5d1b4f59800c56f669646413ae8ac8e2d7f9024682109674'}`,
          ),
          receiptsRoot: hexToBytes(
            `0x${'b37715c7e4a96abd1e2b4dfe42cd1bd3508a29e5e4282387912c6105baeeebd8'}${'58817b58bbb72e42999daf954fa837ffc989f7b700e95602106e4255f0d4af41'}`,
          ),
          transactionsRoot: await blockQrl.genQRLTransactionsRoot(transactions),
          withdrawalsRoot: await blockQrl.genQRLWithdrawalsRoot([]),
        },
        transactions,
        withdrawals: [],
      })
    const transfers = [transfer(0n, 5n), transfer(1n, 7n)]
    const signed = await block(transfers)
    assert.strictEqual(
      bytesToHex(signed.hash()),
      `0x${'4f09c472849add457e404937f370b4161e311c6de4ec6885554f2b1ae8137087'}${'fe25951c17af0981f30242abca074a5364c95385131400b497d04c819b1eb681'}`,
    )

    // A signature that is not one over its transaction: go-qrl does not
    // apply the transaction, and refuses the block.
    const signature = new Uint8Array(transfers[1].signature)
    signature[100] ^= 1
    const changed = await block([
      transfers[0],
      new txQrl.QRLDynamicFeeTransaction({ ...transfers[1], signature }),
    ])
    let refused: qrl.QRLRunBlockError | undefined
    try {
      await vm.insertChain([changed])
    } catch (error) {
      refused = error as qrl.QRLRunBlockError
    }
    assert.strictEqual(refused?.code, 'INVALID_TRANSACTION')
    assert.strictEqual(refused?.txIndex, 1)
    const cause = refused?.cause as qrl.QRLRunTxError
    assert.strictEqual(cause.code, 'INVALID_SENDER')
    assert.strictEqual((cause.cause as txQrl.QRLSigningError).code, 'INVALID_SIGNATURE')
    assert.deepEqual((await blockchain.getCanonicalHeadBlock()).hash(), genesis.hash())
    assert.strictEqual(await stateManager.getNonce(from), 0n)

    // No senders are given: the block is taken, as go-qrl takes it, and
    // leaves the state its header has.
    const [result] = await vm.insertChain([signed])
    assert.strictEqual(result?.gasUsed, 42000n)
    assert.deepEqual((await blockchain.getCanonicalHeadBlock()).hash(), signed.hash())
    assert.strictEqual(await stateManager.getNonce(from), 2n)
    assert.strictEqual(await stateManager.getBalance(from), 999963249999915988n)
    assert.strictEqual(await stateManager.getBalance(address(0x0d)), 12n)
    assert.strictEqual(await stateManager.getBalance(address(0x0c)), 84000n)
  })

  it('refuses a block on a parent whose state is not kept', async () => {
    // A block the blockchain was given without it being run has no state.
    const { vm, blockchain, a1, a2, b1, chain } = await setup()
    await blockchain.putBlock(a1)
    assert.strictEqual(await code(() => vm.insertChain([a2])), 'PRUNED_ANCESTOR')
    assert.strictEqual(await code(() => vm.setCanonicalHead(a1.hash())), 'PRUNED_ANCESTOR')
    // It is run when it comes, and is the head then, as its child after it.
    await vm.insertChain([b1])
    assert.strictEqual(await chain(), 'b1 | genesis b1 | 0 9000000000 0')
    await vm.insertChain([a1, a2])
    assert.strictEqual(await chain(), 'a2 | genesis a1 a2 | 7000000000 0 0')

    // A state manager that keeps one state has that of the head only.
    const one = await setup({ stateRootsKept: 1 })
    await one.vm.insertChain([one.a1])
    assert.strictEqual(await code(() => one.vm.insertChain([one.b1])), 'PRUNED_ANCESTOR')
    assert.strictEqual(await one.chain(), 'a1 | genesis a1 | 3000000000 0 0')
    await one.vm.insertChain([one.a2])
    assert.strictEqual(await one.chain(), 'a2 | genesis a1 a2 | 7000000000 0 0')
    // Going back to a block without its state goes on to one that has it:
    // there is none here, and the chain is at its genesis.
    await one.vm.resetCanonicalHead(1n)
    assert.deepEqual(
      (await one.blockchain.getCanonicalHeadBlock()).hash(),
      one.blockchain.genesisBlock.hash(),
    )
  })

  it('needs a blockchain that blocks can be taken into', async () => {
    const { stateManager, a1, blockchain } = await setup()

    const without = new qrl.QRLVM({ stateManager })
    assert.strictEqual(await code(() => without.insertChain([a1])), 'NO_BLOCKCHAIN')
    const checking = new qrl.QRLVM({
      stateManager,
      blockchain: { validateHeader: (header) => blockchain.validateHeader(header) },
    })
    assert.strictEqual(await code(() => checking.insertChain([a1])), 'NO_BLOCKCHAIN')
    assert.strictEqual(await code(() => checking.setCanonicalHead(a1.hash())), 'NO_BLOCKCHAIN')
    assert.strictEqual(await code(() => checking.resetCanonicalHead(0n)), 'NO_BLOCKCHAIN')

    // Without a VM, the blocks are taken with a blockchain and a state manager.
    const results = await qrl.insertQRLChain({
      blocks: [a1],
      blockchain,
      stateManager,
      chainId: 1n,
    })
    assert.strictEqual(bytesToHex(results[0]!.stateRoot), ROOTS.a1)
    assert.deepEqual((await blockchain.getCanonicalHeadBlock()).hash(), a1.hash())
  })
})
