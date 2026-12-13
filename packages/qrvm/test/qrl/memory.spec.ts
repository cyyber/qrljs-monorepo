import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

describe('Memory', () => {
  it('stores and loads 64-byte words', () => {
    const memory = new qrl.Memory()
    const value = qrl.Uint512.fromBigInt(0x1234n)

    memory.setWord(4, value)

    assert.strictEqual(memory.length(), 128)
    assert.strictEqual(memory.getWord(4).toBigInt(), 0x1234n)
    assert.strictEqual(memory.getCopy(4, 64).length, 64)
  })

  it('stores a single low byte for MSTORE8 behavior', () => {
    const memory = new qrl.Memory()

    memory.setByte(2, qrl.Uint512.fromBigInt(0x1234n))

    assert.deepEqual([...memory.getCopy(0, 4)], [0, 0, 0x34, 0])
  })

  it('returns defensive copies', () => {
    const memory = new qrl.Memory()
    memory.set(0, 2, new Uint8Array([1, 2]))

    const copy = memory.getCopy(0, 2)
    copy[0] = 9

    assert.deepEqual([...memory.getCopy(0, 2)], [1, 2])
  })

  it('aligns memory growth to 64-byte words', () => {
    const memory = new qrl.Memory()

    memory.setByte(64, qrl.Uint512.fromBigInt(0x01n))

    assert.strictEqual(memory.length(), 128)
  })

  it('keeps what it holds, and reads zeros past it, as it grows', () => {
    const memory = new qrl.Memory()

    for (let word = 0; word < 100; word++) {
      memory.setWord(word * 64, qrl.Uint512.fromBigInt(BigInt(word + 1)))
      assert.strictEqual(memory.length(), (word + 1) * 64)
    }
    for (let word = 0; word < 100; word++) {
      assert.strictEqual(memory.getWord(word * 64).toBigInt(), BigInt(word + 1))
    }

    // What lies past the memory in use has never been written.
    assert.isTrue(memory.getCopy(100 * 64, 640).every((byte) => byte === 0))
    assert.strictEqual(memory.length(), 110 * 64)
  })

  it('does not copy the memory each time it grows by a word', { timeout: 5000 }, () => {
    const memory = new qrl.Memory()
    const zero = qrl.Uint512.fromBigInt(0n)

    // A loop that clears an array writes memory like this. Copying the memory
    // at every word took minutes for the size a block's gas can pay for.
    const words = 100_000
    for (let word = 0; word < words; word++) {
      memory.setWord(word * 64, zero)
    }

    assert.strictEqual(memory.length(), words * 64)
  })

  it('does not grow memory for zero-length reads', () => {
    const memory = new qrl.Memory()

    assert.deepEqual([...memory.getCopy(10, 0)], [])
    assert.strictEqual(memory.length(), 0)
  })

  it('does not grow memory for zero-length writes', () => {
    const memory = new qrl.Memory()

    memory.set(10, 0, new Uint8Array(0))

    assert.strictEqual(memory.length(), 0)
  })
})
