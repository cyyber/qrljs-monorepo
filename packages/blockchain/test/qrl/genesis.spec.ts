import { qrl as blockQrl } from '@theqrl/block'
import { bytesToHex, hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

// The hashes go-qrl gives the genesis blocks it makes from these values.
const EMPTY_GENESIS_HASH = `0x${'b389d38f24279757af19b627d195f0849bd85755b9f700a0034a887d0e37a26c'}${'ba21105792b9201d805eee9db8941d864955957fc64658cb235343c49a06409e'}`
const GENESIS_HASH = `0x${'8720f31453f137daed9b478ec2749ab50e8ef22a0909e907c8f9ba5a2ad9d0af'}${'ae8042f229518016d522cbcff3c762b54d3ecc78f62c3006e534f7dacd66d89e'}`
const GENESIS_STATE_ROOT = `0x${'d026e630fe85ca125c1c22652a44c015eb5a0750a423ba9c434a0929978c3d6d'}${'428bb70c379dd8cbb469b7de0f692a24ddecff75557b3581ad5e6176f93bd950'}`

const genesis: qrl.QRLGenesisData = {
  timestamp: 1000n,
  extraData: new TextEncoder().encode('qrl'),
  gasLimit: 10_000_000n,
  baseFee: 1_000_000_000n,
  alloc: {
    [utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(1)).toString()]: { balance: 5n },
  },
}

describe('QRL genesis block', () => {
  it('is the block go-qrl makes from a genesis', async () => {
    const stateRoot = await qrl.genQRLGenesisStateRoot(genesis.alloc)
    assert.strictEqual(bytesToHex(stateRoot), GENESIS_STATE_ROOT)

    const block = qrl.createQRLGenesisBlock(genesis, stateRoot)
    assert.strictEqual(bytesToHex(block.hash()), GENESIS_HASH)
    assert.strictEqual(block.header.number, 0n)
    assert.strictEqual(block.transactions.length, 0)
    assert.strictEqual(block.withdrawals.length, 0)
    // Its body is that of its header.
    await block.validateData()
  })

  it('has the gas limit and the base fee of go-qrl when it is given none', async () => {
    const block = qrl.createQRLGenesisBlock({}, await qrl.genQRLGenesisStateRoot())

    assert.strictEqual(bytesToHex(block.hash()), EMPTY_GENESIS_HASH)
    assert.strictEqual(block.header.gasLimit, 4712388n)
    assert.strictEqual(qrl.QRL_GENESIS_GAS_LIMIT, 4712388n)
    assert.strictEqual(block.header.baseFee, blockQrl.QRL_INITIAL_BASE_FEE)

    // A gas limit of nothing is none, a base fee of nothing is one.
    const stateRoot = await qrl.genQRLGenesisStateRoot()
    assert.strictEqual(
      bytesToHex(qrl.createQRLGenesisBlock({ gasLimit: 0n }, stateRoot).hash()),
      EMPTY_GENESIS_HASH,
    )
    const free = qrl.createQRLGenesisBlock({ baseFee: 0n }, stateRoot)
    assert.strictEqual(free.header.baseFee, 0n)
    assert.notStrictEqual(bytesToHex(free.hash()), EMPTY_GENESIS_HASH)
  })

  it('starts a blockchain', async () => {
    const empty = await qrl.createQRLBlockchain()
    assert.strictEqual(bytesToHex(empty.genesisBlock.hash()), EMPTY_GENESIS_HASH)

    const blockchain = await qrl.createQRLBlockchain({ genesis })
    assert.strictEqual(bytesToHex(blockchain.genesisBlock.hash()), GENESIS_HASH)
    assert.deepEqual(await blockchain.getCanonicalHeadBlock(), blockchain.genesisBlock)
    assert.deepEqual((await blockchain.getBlock(0n)).hash(), blockchain.genesisBlock.hash())

    // The state root, if it is given, is not derived from the accounts.
    const rooted = await qrl.createQRLBlockchain({
      genesis: { ...genesis, alloc: undefined },
      genesisStateRoot: hexToBytes(GENESIS_STATE_ROOT),
    })
    assert.strictEqual(bytesToHex(rooted.genesisBlock.hash()), GENESIS_HASH)

    // A genesis block, if it is given, is the one of the chain.
    const given = await qrl.createQRLBlockchain({ genesisBlock: empty.genesisBlock, genesis })
    assert.strictEqual(bytesToHex(given.genesisBlock.hash()), EMPTY_GENESIS_HASH)
  })
})
