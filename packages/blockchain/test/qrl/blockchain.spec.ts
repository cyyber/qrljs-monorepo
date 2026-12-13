import { qrl as blockQrl } from '@theqrl/block'
import { bytesToHex, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

// Two chains of empty blocks on one genesis, as they were given to go-qrl:
// a1 a2 a3, and b2 b3 b4 on a1. The hashes are those go-qrl has for them.
const A1_HASH = `0x${'0d5ea2d596e8639682255d2a41cb8b63e91ddc38b68fe1e0cb2de973d87d8223'}${'123573c754085f7304f54bfc3b3a18bcdb353f06b09f0dd2fdcb7f8559b8ec5e'}`
const A3_HASH = `0x${'258c58f2703b6aa7c62a1db41be38288988c3d7e385e23272182c02549a17fff'}${'5d99273c61a5de8881fb545d8a7eafaa3c1f0ccd00d8c4bfed383f0a210f69dc'}`
const B4_HASH = `0x${'f2ec8d7838a9c5ffb03e2dbeb0be74323a16733602343e2d284a6cb16f43207c'}${'1d459552908363191c47ef33d21e9810ad38e1c9a8095eb8e44630ea6e2355ad'}`

function child(
  parent: blockQrl.QRLBlock,
  extra: string,
  seconds: bigint,
  header: blockQrl.QRLBlockHeaderData = {},
): blockQrl.QRLBlock {
  return new blockQrl.QRLBlock({
    header: {
      parentHash: parent.hash(),
      number: parent.header.number + 1n,
      gasLimit: parent.header.gasLimit,
      timestamp: parent.header.timestamp + seconds,
      extraData: new TextEncoder().encode(extra),
      baseFee: parent.header.calcNextBaseFee(),
      stateRoot: parent.header.stateRoot,
      ...header,
    },
  })
}

async function setup(options: { validateBlocks?: boolean } = {}) {
  const blockchain = await qrl.createQRLBlockchain({
    genesis: {
      timestamp: 1000n,
      extraData: new TextEncoder().encode('qrl'),
      gasLimit: 10_000_000n,
      baseFee: 1_000_000_000n,
      alloc: {
        [utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(1)).toString()]: { balance: 5n },
      },
    },
    ...options,
  })
  const genesis = blockchain.genesisBlock
  const a1 = child(genesis, 'a', 10n)
  const a2 = child(a1, 'a', 10n)
  const a3 = child(a2, 'a', 10n)
  const b2 = child(a1, 'b', 5n)
  const b3 = child(b2, 'b', 5n)
  const b4 = child(b3, 'b', 5n)
  const blocks = { genesis, a1, a2, a3, b2, b3, b4 }
  const names = new Map(
    Object.entries(blocks).map(([name, block]) => [bytesToHex(block.hash()), name]),
  )

  // The names of the head, of the canonical chain, and of the blocks the chain has.
  async function chain(): Promise<string> {
    const canonical: string[] = []
    for (let number = 0n; number < 6n; number++) {
      const hash = await blockchain.safeNumberToHash(number)
      if (hash !== false) {
        canonical.push(names.get(bytesToHex(hash))!)
      }
    }
    const has: string[] = []
    for (const [name, block] of Object.entries(blocks)) {
      if (name !== 'genesis' && (await blockchain.hasBlock(block.hash()))) {
        has.push(name)
      }
    }
    const head = names.get(bytesToHex((await blockchain.getCanonicalHeadBlock()).hash()))
    return `${head} | ${canonical.join(' ')} | ${has.join(' ')}`
  }
  return { blockchain, ...blocks, chain }
}

async function code(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  } catch (error) {
    return (error as { code: string }).code
  }
  return assert.fail('Expected to be refused')
}

describe('QRLBlockchain', () => {
  it('takes blocks and chooses its head as go-qrl does', async () => {
    const { blockchain, genesis, a1, a2, a3, b2, b3, b4, chain } = await setup()
    assert.strictEqual(bytesToHex(a1.hash()), A1_HASH)
    assert.strictEqual(bytesToHex(a3.hash()), A3_HASH)
    assert.strictEqual(bytesToHex(b4.hash()), B4_HASH)
    assert.deepEqual(
      [a1, a2, a3].map((block) => block.header.baseFee),
      [875000000n, 765625000n, 669921875n],
    )
    assert.strictEqual(await chain(), 'genesis | genesis | ')

    // What go-qrl has as its head, its canonical chain and its blocks after
    // each of these steps.
    await blockchain.putBlocks([a1, a2, a3])
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | a1 a2 a3')

    // A block on a side chain becomes the head: the last block taken is.
    await blockchain.putBlocks([b2])
    assert.strictEqual(await chain(), 'b2 | genesis a1 b2 | a1 a2 a3 b2')

    // A block the chain has becomes the head again, if it is on a side chain,
    await blockchain.putBlocks([a3])
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | a1 a2 a3 b2')
    // and is left where it is on the canonical chain.
    await blockchain.putBlocks([a2])
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | a1 a2 a3 b2')

    // A block needs its parent,
    assert.strictEqual(await code(() => blockchain.putBlocks([b4])), 'UNKNOWN_ANCESTOR')
    // and blocks that are taken together are a chain.
    assert.strictEqual(await code(() => blockchain.putBlocks([a1, a3])), 'NON_CONTIGUOUS_INSERT')
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | a1 a2 a3 b2')

    // A block can be taken without becoming the head,
    await blockchain.putBlock(b3, { setHead: false })
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | a1 a2 a3 b2 b3')
    // but one of a side chain that the chain has becomes it all the same.
    await blockchain.putBlock(b2, { setHead: false })
    assert.strictEqual(await chain(), 'b2 | genesis a1 b2 | a1 a2 a3 b2 b3')
    await blockchain.putBlocks([a3])
    assert.strictEqual(await chain(), 'a3 | genesis a1 a2 a3 | a1 a2 a3 b2 b3')

    // The head is set to a block the chain has,
    await blockchain.setCanonicalHead(b3.hash())
    assert.strictEqual(await chain(), 'b3 | genesis a1 b2 b3 | a1 a2 a3 b2 b3')
    await blockchain.putBlocks([b4])
    assert.strictEqual(await chain(), 'b4 | genesis a1 b2 b3 b4 | a1 a2 a3 b2 b3 b4')
    // also to one before the head.
    await blockchain.setCanonicalHead(a1.hash())
    assert.strictEqual(await chain(), 'a1 | genesis a1 | a1 a2 a3 b2 b3 b4')
    assert.strictEqual(
      await code(() => blockchain.setCanonicalHead(new Uint8Array(64))),
      'BLOCK_NOT_FOUND',
    )

    // The genesis block has no parent, and is not taken as a block.
    assert.strictEqual(await code(() => blockchain.putBlocks([genesis])), 'UNKNOWN_ANCESTOR')

    await blockchain.setCanonicalHead(b4.hash())
    assert.strictEqual(await chain(), 'b4 | genesis a1 b2 b3 b4 | a1 a2 a3 b2 b3 b4')

    // Going back to a block drops the blocks after it, those of the side
    // chains too. There is no going forward.
    await blockchain.resetCanonicalHead(5n)
    assert.strictEqual(await chain(), 'b4 | genesis a1 b2 b3 b4 | a1 a2 a3 b2 b3 b4')
    await blockchain.resetCanonicalHead(2n)
    assert.strictEqual(await chain(), 'b2 | genesis a1 b2 | a1 a2 b2')
    await blockchain.putBlocks([b3, b4])
    assert.strictEqual(await chain(), 'b4 | genesis a1 b2 b3 b4 | a1 a2 b2 b3 b4')
  })

  it('gives its blocks by hash and by number', async () => {
    const { blockchain, genesis, a1, a2, a3, b2 } = await setup()
    await blockchain.putBlocks([a1, a2, a3])
    await blockchain.putBlock(b2, { setHead: false })

    assert.deepEqual((await blockchain.getBlock(a2.hash())).hash(), a2.hash())
    assert.deepEqual((await blockchain.getBlock(b2.hash())).hash(), b2.hash())
    // By number, a block is one of the canonical chain.
    assert.deepEqual((await blockchain.getBlock(2n)).hash(), a2.hash())
    assert.deepEqual((await blockchain.getBlock(2)).hash(), a2.hash())
    assert.deepEqual((await blockchain.getCanonicalHeader(1n)).hash(), a1.hash())
    assert.deepEqual((await blockchain.getCanonicalHeadHeader()).hash(), a3.hash())
    assert.deepEqual(await blockchain.safeNumberToHash(0n), genesis.hash())
    assert.isFalse(await blockchain.safeNumberToHash(4n))
    assert.strictEqual(await code(() => blockchain.getBlock(4n)), 'BLOCK_NOT_FOUND')
    assert.strictEqual(
      await code(() => blockchain.getBlock(new Uint8Array(64).fill(7))),
      'BLOCK_NOT_FOUND',
    )
    assert.strictEqual(await code(() => blockchain.getCanonicalHeader(9n)), 'BLOCK_NOT_FOUND')
    assert.isFalse(await blockchain.hasBlock(new Uint8Array(64).fill(7)))
  })

  it('checks a header against the parent it finds', async () => {
    const { blockchain, genesis, a1, a2, b3 } = await setup()
    await blockchain.putBlock(a1)

    await blockchain.validateHeader(a2.header)
    await blockchain.validateBlock(a2)
    assert.strictEqual(await code(() => blockchain.validateHeader(b3.header)), 'UNKNOWN_ANCESTOR')
    assert.strictEqual(
      await code(() => blockchain.validateHeader(genesis.header)),
      'UNKNOWN_ANCESTOR',
    )

    const refused: Array<[blockQrl.QRLBlockHeaderData, string]> = [
      [{ timestamp: a1.header.timestamp }, 'INVALID_TIMESTAMP'],
      [{ extraData: new Uint8Array(33) }, 'EXTRA_DATA_TOO_LONG'],
      [{ gasLimit: 20_000_001n }, 'GAS_LIMIT_TOO_HIGH'],
      [{ gasUsed: 10_000_001n }, 'GAS_USED_ABOVE_GAS_LIMIT'],
      [{ number: 3n }, 'INVALID_NUMBER'],
      [{ gasLimit: 4999n }, 'GAS_LIMIT_TOO_LOW'],
      [{ baseFee: a2.header.baseFee + 1n }, 'INVALID_BASE_FEE'],
    ]
    for (const [header, expected] of refused) {
      const block = child(a1, 'a', 10n, header)
      assert.strictEqual(await code(() => blockchain.validateHeader(block.header)), expected)
      assert.strictEqual(await code(() => blockchain.validateBlock(block)), expected)
      assert.strictEqual(await code(() => blockchain.putBlock(block)), expected)
      assert.isFalse(await blockchain.hasBlock(block.hash()))
    }
    assert.deepEqual((await blockchain.getCanonicalHeadBlock()).hash(), a1.hash())
  })

  it('checks the body of a block it does not have, after its header', async () => {
    const { blockchain, a1, a2 } = await setup()
    await blockchain.putBlock(a1)
    const withdrawal = new blockQrl.QRLWithdrawal({
      index: 1n,
      validatorIndex: 2n,
      address: utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(3)),
      amount: 4n,
    })

    // The header of a2 with a body that is not its own.
    const tampered = new blockQrl.QRLBlock({ header: a2.header, withdrawals: [withdrawal] })
    assert.deepEqual(tampered.hash(), a2.hash())
    assert.strictEqual(
      await code(() => blockchain.validateBlock(tampered)),
      'WITHDRAWALS_ROOT_MISMATCH',
    )
    assert.strictEqual(await code(() => blockchain.putBlock(tampered)), 'WITHDRAWALS_ROOT_MISMATCH')
    assert.isFalse(await blockchain.hasBlock(a2.hash()))

    // The header is looked at first.
    const late = new blockQrl.QRLBlock({
      header: child(a1, 'a', 0n).header,
      withdrawals: [withdrawal],
    })
    assert.strictEqual(await code(() => blockchain.putBlock(late)), 'INVALID_TIMESTAMP')

    // As in go-qrl, a block the chain has is known by its hash, and its body
    // is not looked at again.
    await blockchain.putBlock(a2)
    await blockchain.putBlock(tampered)
    assert.strictEqual((await blockchain.getBlock(a2.hash())).withdrawals.length, 0)
  })

  it('takes a block unchecked when it is told to', async () => {
    const { blockchain, a1, b3 } = await setup({ validateBlocks: false })

    const late = child(blockchain.genesisBlock, 'late', 0n)
    await blockchain.putBlock(late)
    assert.deepEqual((await blockchain.getCanonicalHeadBlock()).hash(), late.hash())

    // It still needs its parent, and the number after it.
    assert.strictEqual(await code(() => blockchain.putBlock(b3)), 'UNKNOWN_ANCESTOR')
    assert.strictEqual(
      await code(() => blockchain.putBlock(child(late, 'far', 10n, { number: 5n }))),
      'INVALID_NUMBER',
    )
    await blockchain.putBlock(a1)
    assert.deepEqual((await blockchain.getCanonicalHeadBlock()).hash(), a1.hash())
  })

  it('gives the hashes of the blocks before a block', async () => {
    const { blockchain, genesis, a1, a2, a3, b2, b3, b4 } = await setup()
    await blockchain.putBlocks([a1, a2, a3])
    await blockchain.putBlock(b2, { setHead: false })
    await blockchain.putBlock(b3, { setHead: false })

    // Those of the chain the block is on, not those of the canonical chain.
    assert.deepEqual(
      await blockchain.getAncestorHashes(b4.header),
      new Map([
        [3n, b3.hash()],
        [2n, b2.hash()],
        [1n, a1.hash()],
        [0n, genesis.hash()],
      ]),
    )
    assert.deepEqual(
      await blockchain.getAncestorHashes(a3.header, 2),
      new Map([
        [2n, a2.hash()],
        [1n, a1.hash()],
      ]),
    )
    assert.deepEqual(await blockchain.getAncestorHashes(genesis.header), new Map())

    // The hash of the parent is taken from the header, and nothing is known
    // of what is before a block the chain does not have.
    const orphan = child(b4, 'b', 5n)
    assert.deepEqual(await blockchain.getAncestorHashes(orphan.header), new Map([[4n, b4.hash()]]))
  })

  it('is copied with its blocks and its head', async () => {
    const { blockchain, a1, a2, b2 } = await setup()
    await blockchain.putBlocks([a1, a2])

    const copy = blockchain.shallowCopy()
    assert.deepEqual((await copy.getCanonicalHeadBlock()).hash(), a2.hash())
    assert.deepEqual(copy.genesisBlock.hash(), blockchain.genesisBlock.hash())

    await copy.putBlock(b2)
    assert.deepEqual((await copy.getCanonicalHeadBlock()).hash(), b2.hash())
    assert.deepEqual((await blockchain.getCanonicalHeadBlock()).hash(), a2.hash())
    assert.isFalse(await blockchain.hasBlock(b2.hash()))
  })
})
