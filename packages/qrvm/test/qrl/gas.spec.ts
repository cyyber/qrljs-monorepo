import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

describe('QRL gas accounting helpers', () => {
  it('calculates 64-byte gas words', () => {
    assert.strictEqual(qrl.wordGas(0), 0n)
    assert.strictEqual(qrl.wordGas(1), 1n)
    assert.strictEqual(qrl.wordGas(64), 1n)
    assert.strictEqual(qrl.wordGas(65), 2n)
  })

  it('calculates quadratic QRL memory gas totals and expansion deltas', () => {
    assert.strictEqual(qrl.memoryTotalGas(0), 0n)
    assert.strictEqual(qrl.memoryTotalGas(64), 3n)
    assert.strictEqual(qrl.memoryTotalGas(128), 6n)
    assert.strictEqual(qrl.memoryTotalGas(1024), 48n)
    assert.strictEqual(qrl.memoryExpansionGas(0, 64), 3n)
    assert.strictEqual(qrl.memoryExpansionGas(64, 128), 3n)
    assert.strictEqual(qrl.memoryExpansionGas(128, 64), 0n)
    assert.strictEqual(qrl.memoryExpansionGas(0, 1536), 73n)
  })

  it('rejects invalid memory gas sizes', () => {
    assert.throws(() => qrl.wordGas(-1), qrl.VMError)
    assert.throws(() => qrl.memoryTotalGas(qrl.MAX_MEMORY_GAS_SIZE + 1n), qrl.VMError)
  })

  it('maps QRL static opcode gas from go-qrl', () => {
    assert.strictEqual(qrl.baseGas(0x00), 0n)
    assert.strictEqual(qrl.baseGas(0x01), 3n)
    assert.strictEqual(qrl.baseGas(0x02), 5n)
    assert.strictEqual(qrl.baseGas(0x08), 8n)
    assert.strictEqual(qrl.baseGas(0x1e), 5n)
    assert.strictEqual(qrl.baseGas(0x5c), 100n)
    assert.strictEqual(qrl.baseGas(0x5d), 100n)
    assert.strictEqual(qrl.baseGas(0x5e), 3n)
    assert.strictEqual(qrl.baseGas(0x57), 10n)
    assert.strictEqual(qrl.baseGas(0x40), 20n)
    assert.strictEqual(qrl.baseGas(0x30), 2n)
    assert.strictEqual(qrl.baseGas(0x5f), 2n)
    assert.strictEqual(qrl.baseGas(0x60), 3n)
    assert.strictEqual(qrl.baseGas(0x9f), 3n)
    assert.strictEqual(qrl.baseGas(0xa0), 3n)
    assert.strictEqual(qrl.baseGas(0xbf), 3n)
    assert.strictEqual(qrl.baseGas(0x20), 30n)
    assert.strictEqual(qrl.baseGas(0x21), 60n)
    assert.strictEqual(qrl.baseGas(0x31), 100n)
    assert.strictEqual(qrl.baseGas(0x3c), 100n)
    assert.strictEqual(qrl.baseGas(0xf1), 100n)
    assert.strictEqual(qrl.baseGas(0xfa), 100n)
    assert.strictEqual(qrl.baseGas(0xf0), 32000n)
    assert.strictEqual(qrl.baseGas(0xf5), 32000n)
    assert.strictEqual(qrl.baseGas(0xc0), 0n)
    assert.strictEqual(qrl.baseGas(0xf3), 0n)
    assert.strictEqual(qrl.baseGas(0xfd), 0n)
    assert.throws(() => qrl.baseGas(0xf2), qrl.VMError)
    assert.throws(() => qrl.baseGas(0xff), qrl.VMError)
  })

  it('calculates dynamic gas components', () => {
    assert.strictEqual(qrl.copyGas(0), 0n)
    assert.strictEqual(qrl.copyGas(1), 3n)
    assert.strictEqual(qrl.copyGas(65), 6n)
    assert.strictEqual(qrl.keccak256DynamicGas(1), 6n)
    assert.strictEqual(qrl.keccak256DynamicGas(65), 12n)
    assert.strictEqual(qrl.logDynamicGas(2, 10), 1205n)
    assert.strictEqual(qrl.createInitCodeGas(65), 4n)
    assert.strictEqual(qrl.create2InitCodeGas(65), 28n)
    assert.strictEqual(qrl.expDynamicGas(0), 10n)
    assert.strictEqual(qrl.expDynamicGas(3), 160n)
  })

  it('combines dynamic gas by opcode without executing it', () => {
    assert.strictEqual(qrl.dynamicGas(0x20, { hashSizeBytes: 65, memoryTargetBytes: 64 }), 15n)
    assert.strictEqual(qrl.dynamicGas(0xc2, { logDataSizeBytes: 10 }), 1205n)
    assert.strictEqual(qrl.dynamicGas(0xf5, { initCodeSizeBytes: 65 }), 28n)
    assert.strictEqual(qrl.dynamicGas(0x52, { memoryCurrentBytes: 64, memoryTargetBytes: 128 }), 3n)
  })

  it('calculates QRL call dynamic gas and child call gas', () => {
    assert.strictEqual(
      qrl.callDynamicGas({
        memoryCurrentBytes: 0,
        inputOffset: 0,
        inputSizeBytes: 64,
        outputOffset: 64,
        outputSizeBytes: 64,
        warmAccess: false,
      }),
      2506n,
    )
    assert.strictEqual(
      qrl.callDynamicGas({
        memoryCurrentBytes: 128,
        inputOffset: 0,
        inputSizeBytes: 64,
        outputOffset: 64,
        outputSizeBytes: 64,
        transfersValue: true,
        createsAccount: true,
        warmAccess: true,
      }),
      34000n,
    )
    assert.strictEqual(qrl.childCallGas(10000n, 100n, 5000n), 5000n)
    assert.strictEqual(qrl.childCallGas(10000n, 100n, 9900n), 9746n)
  })

  it('says what go-qrl has as the cost of a call the gas does not pay for', () => {
    const unpaid = (...args: Parameters<typeof qrl.childCallGas>): bigint => {
      try {
        qrl.childCallGas(...args)
      } catch (error) {
        assert.instanceOf(error, qrl.VMOutOfGas)
        assert.strictEqual((error as qrl.VMOutOfGas).message, 'QRL out of gas')
        return (error as qrl.VMOutOfGas).gasCost
      }
      throw new Error('the call was paid for')
    }

    // Each is what go-qrl's struct logger has, less the 100 of a call's fixed
    // cost. Value to a new account that is not warm: 2500 + 9000 + 25000, and
    // the 0xffff the call asks for, which go-qrl hands over in its reckoning.
    assert.strictEqual(unpaid(4883n, 36500n, 0xffffn, 2500n), 102035n)
    // The same call to a warm account.
    assert.strictEqual(unpaid(4884n, 34000n, 0xffffn), 99535n)
    // Not even the gas for an account that is not warm: go-qrl has no cost.
    assert.strictEqual(unpaid(83n, 36500n, 0xffffn, 2500n), 0n)
    // A call that asks for more than it can be handed is handed all but a
    // 64th of what is left: of gas that wrapped around, since the rest of the
    // cost is more than there was.
    assert.strictEqual(unpaid(4883n, 36500n, (1n << 64n) - 1n, 2500n), 18158513697557845250n)
    assert.strictEqual(unpaid(4883n, 36500n, 1n << 64n, 2500n), 18158513697557845250n)
  })

  it('fails for lack of gas, with no cost, where go-qrl cannot work one out', () => {
    for (const fails of [
      () => qrl.memoryTotalGas(qrl.MAX_MEMORY_GAS_SIZE + 1n),
      () =>
        qrl.sStoreDynamicGas({
          gasRemaining: 2300n,
          currentEqualsValue: false,
          originalEqualsCurrent: true,
          originalIsEmpty: true,
          currentIsEmpty: true,
          valueIsEmpty: false,
          originalEqualsValue: false,
          warmAccess: false,
        }),
    ]) {
      try {
        fails()
        assert.fail('did not fail')
      } catch (error) {
        assert.instanceOf(error, qrl.VMOutOfGas)
        assert.strictEqual((error as qrl.VMOutOfGas).gasCost, 0n)
      }
    }
    // go-qrl costs memory of as many words as 2^32 - 1, and no more.
    assert.strictEqual(qrl.MAX_MEMORY_GAS_SIZE, 0x3fffffffc0n)
    assert.strictEqual(qrl.memoryTotalGas(qrl.MAX_MEMORY_GAS_SIZE), 36028809887088637n)
  })
})
