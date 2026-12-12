import { qrl as stateQrl } from '@theqrl/statemanager'
import { hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function pushAddress(addr: utilQrl.QRLAddress): number[] {
  return [0x9f, ...addr.toBytes()]
}

function callCode(target: utilQrl.QRLAddress, value = 0): number[] {
  return [
    0x60,
    0x40,
    0x5f,
    0x5f,
    0x5f,
    value === 0 ? 0x5f : 0x60,
    ...(value === 0 ? [] : [value]),
    ...pushAddress(target),
    0x61,
    0x10,
    0x00,
    0xf1,
  ]
}

function staticCallCode(target: utilQrl.QRLAddress): number[] {
  return [0x60, 0x40, 0x5f, 0x5f, 0x5f, ...pushAddress(target), 0x61, 0x10, 0x00, 0xfa]
}

function delegateCallCode(target: utilQrl.QRLAddress): number[] {
  return [0x60, 0x40, 0x5f, 0x5f, 0x5f, ...pushAddress(target), 0x61, 0x80, 0x00, 0xf4]
}

describe('QRLEVM call opcodes', () => {
  it('executes CALL and exposes child return data', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(1)
    const target = address(2)
    await stateManager.putCode(
      target,
      new Uint8Array([0x60, 0x2a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]),
    )
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array([...callCode(target), 0x3d, 0x60, 0x40, 0x52, 0x60, 0x80, 0x5f, 0xf3]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(result.returnValue[63], 0x2a)
    assert.strictEqual(result.returnValue[127], 0x40)
  })

  it('transfers value on successful CALL and rolls it back on failed CALL', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(3)
    const target = address(4)
    await stateManager.setBalance(caller, 10n)
    await stateManager.putCode(target, new Uint8Array([0x00]))
    const evm = new qrl.QRLEVM({ stateManager })

    const success = await evm.runCode({
      to: caller,
      code: new Uint8Array([...callCode(target, 3), 0x00]),
    })
    assert.isUndefined(success.exceptionError)
    assert.strictEqual(success.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(await stateManager.getBalance(caller), 7n)
    assert.strictEqual(await stateManager.getBalance(target), 3n)

    const failed = await evm.runCode({
      to: caller,
      code: new Uint8Array([...callCode(target, 9), 0x00]),
    })
    assert.isUndefined(failed.exceptionError)
    assert.strictEqual(failed.stack?.pop().toBigInt(), 0n)
    assert.strictEqual(await stateManager.getBalance(caller), 7n)
    assert.strictEqual(await stateManager.getBalance(target), 3n)
  })

  it('runs STATICCALL with static restrictions and discards failed child writes', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(5)
    const target = address(6)
    await stateManager.putCode(target, new Uint8Array([0x60, 0x2a, 0x5f, 0x55, 0x00]))
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array([...staticCallCode(target), 0x00]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 0n)
    assert.isTrue(
      stateQrl.isEmptyQRLStorageValue(await stateManager.getStorage(target, new Uint8Array(64))),
    )
  })

  it('drops an empty account that a call touches as go-qrl does', async () => {
    // go-qrl touches the account a CALL or a STATICCALL is made to, and keeps
    // no empty account that was touched: one without nonce, balance and code,
    // as a genesis can put in a state. A touch in a frame that is reverted is
    // undone with it.
    const empty = address(2)
    const other = address(3)
    const stop = 0x00
    const revert = [0x5f, 0x5f, 0xfd]
    const emptyIsLeftBy = async (code: number[], otherCode: number[] = []): Promise<boolean> => {
      const stateManager = new stateQrl.QRLStateManager()
      await stateManager.putAccount(empty, new stateQrl.QRLAccount())
      await stateManager.putCode(other, new Uint8Array(otherCode))
      await stateManager.setBalance(address(1), 10n)
      const evm = new qrl.QRLEVM({ stateManager })
      await evm.runCode({ to: address(1), code: new Uint8Array(code), gasLimit: 100000n })
      // What go-qrl does when the transaction ends.
      await stateManager.cleanupTouchedAccounts()
      return stateManager.accountExists(empty)
    }

    assert.isFalse(await emptyIsLeftBy([...callCode(empty), stop]))
    assert.isFalse(await emptyIsLeftBy([...staticCallCode(empty), stop]))
    assert.isFalse(await emptyIsLeftBy([...callCode(other), stop], [...callCode(empty), stop]))
    assert.isFalse(
      await emptyIsLeftBy([...staticCallCode(other), stop], [...staticCallCode(empty), stop]),
    )

    // Not touched: a DELEGATECALL runs its code and no more, and so does
    // looking at its balance, at its code and at the hash of it.
    assert.isTrue(await emptyIsLeftBy([...delegateCallCode(empty), stop]))
    assert.isTrue(
      await emptyIsLeftBy([
        ...pushAddress(empty),
        0x31,
        ...pushAddress(empty),
        0x3b,
        ...pushAddress(empty),
        0x3f,
        stop,
      ]),
    )
    // Touched in a frame that is reverted.
    assert.isTrue(await emptyIsLeftBy([...callCode(empty), ...revert]))
    assert.isTrue(await emptyIsLeftBy([...staticCallCode(empty), ...revert]))
    assert.isTrue(await emptyIsLeftBy([...callCode(empty), 0xfe]))
    assert.isTrue(await emptyIsLeftBy([...callCode(other), stop], [...callCode(empty), ...revert]))
    assert.isTrue(
      await emptyIsLeftBy([...callCode(other), stop], [...staticCallCode(empty), ...revert]),
    )
    assert.isTrue(await emptyIsLeftBy([...callCode(other), ...revert], [...callCode(empty), stop]))

    // Touched and then given something, it is empty no more and keeps the
    // storage it had.
    const slot = new Uint8Array(64).fill(1)
    const value = new Uint8Array(64).fill(2)
    const stateManager = new stateQrl.QRLStateManager()
    await stateManager.putAccount(empty, new stateQrl.QRLAccount())
    await stateManager.putStorage(empty, slot, value)
    await stateManager.setBalance(address(1), 10n)
    await new qrl.QRLEVM({ stateManager }).runCode({
      to: address(1),
      code: new Uint8Array([...callCode(empty), ...callCode(empty, 1), stop]),
      gasLimit: 100000n,
    })
    await stateManager.cleanupTouchedAccounts()
    assert.strictEqual(await stateManager.getBalance(empty), 1n)
    assert.deepEqual(await stateManager.getStorage(empty, slot), value)
  })

  it('runs DELEGATECALL against caller storage and address context', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(7)
    const target = address(8)
    await stateManager.putCode(
      target,
      new Uint8Array([0x60, 0x2a, 0x5f, 0x55, 0x30, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]),
    )
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array([...delegateCallCode(target), 0x60, 0x40, 0x5f, 0xf3]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.deepEqual([...result.returnValue], [...caller.toBytes()])
    assert.strictEqual((await stateManager.getStorage(caller, new Uint8Array(64)))[63], 0x2a)
    assert.isTrue(
      stateQrl.isEmptyQRLStorageValue(await stateManager.getStorage(target, new Uint8Array(64))),
    )
  })

  it('charges dynamic QRL CALL memory, account, and child gas', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(9)
    const target = address(10)
    await stateManager.putCode(
      target,
      new Uint8Array([0x60, 0x2a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]),
    )
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      gasLimit: 100000n,
      code: new Uint8Array([...callCode(target), 0x00]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(result.gasUsed, 2636n)
  })

  it('charges warm account access for repeated QRL CALL targets', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(11)
    const target = address(12)
    await stateManager.putCode(target, new Uint8Array([0x00]))
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      gasLimit: 100000n,
      code: new Uint8Array([...callCode(target), 0x50, ...callCode(target), 0x00]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(result.gasUsed, 2739n)
  })

  it('expands memory over the CALL output region as go-qrl does', async () => {
    // A CALL to an empty account with a 64-byte output region that nothing
    // is written to, then MSIZE is returned: go-qrl reports 64 bytes and
    // 2640 gas.
    const result = await new qrl.QRLEVM().runCode({
      gasLimit: 10_000_000n,
      code: hexToBytes('0x6040600060006000600061123461fffff1505960005260406000f3'),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.gasUsed, 2640n)
    assert.strictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), 64n)
  })

  it('charges QRL CALL value transfer and new account gas before child execution', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(13)
    const target = address(14)
    await stateManager.setBalance(caller, 10n)
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      gasLimit: 100000n,
      code: new Uint8Array([...callCode(target, 3), 0x00]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(result.gasUsed, 34321n)
    assert.strictEqual(await stateManager.getBalance(target), 3n)
  })

  it('returns the unspent value-transfer stipend to the caller as go-qrl does', async () => {
    // A CALL with value 1 and no gas of its own, so that the callee runs on
    // the 2300 gas stipend alone. The gas of each case is go-qrl's.
    const callee = utilQrl.QRLAddress.fromBytes(hexToBytes(`0x${'00'.repeat(62)}c0de`))
    const code = hexToBytes('0x6000600060006000600161c0de6000f160005260406000f3')

    for (const [calleeCode, gasUsed, succeeded] of [
      // GAS POP STOP spends 4 gas of the stipend.
      [[0x5a, 0x50, 0x00], 9340n, 1n],
      // An endless loop spends all of it.
      [[0x5b, 0x60, 0x00, 0x56], 11636n, 0n],
    ] as const) {
      const stateManager = new stateQrl.QRLStateManager()
      const caller = address(17)
      await stateManager.setBalance(caller, 1000n)
      await stateManager.putCode(callee, new Uint8Array(calleeCode))

      const result = await new qrl.QRLEVM({ stateManager }).runCode({
        to: caller,
        gasLimit: 10_000_000n,
        code,
      })

      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, gasUsed)
      assert.strictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), succeeded)
    }
  })

  it('returns the gas of a call its caller cannot fund as go-qrl does', async () => {
    // A CALL with value 1 that forwards 65535 gas to an empty account. The gas
    // is go-qrl's, and the same whether the caller has the 1 to send or not.
    const target = utilQrl.QRLAddress.fromBytes(hexToBytes(`0x${'00'.repeat(62)}1234`))
    const code = hexToBytes('0x6000600060006000600161123461fffff160005260406000f3')

    for (const [balance, succeeded] of [
      [1000n, 1n],
      [0n, 0n],
    ] as const) {
      const stateManager = new stateQrl.QRLStateManager()
      const caller = address(18)
      await stateManager.setBalance(caller, balance)

      const result = await new qrl.QRLEVM({ stateManager }).runCode({
        to: caller,
        gasLimit: 10_000_000n,
        code,
      })

      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, 34336n)
      assert.strictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), succeeded)
      assert.strictEqual(await stateManager.getBalance(target), succeeded)
    }
  })

  it('fails a static frame at the depth limit for what it may not do as go-qrl does', async () => {
    // A contract that counts its way down through STATICCALLs to itself. The
    // frame at the depth limit then sends value with a CALL, or runs CREATE,
    // and would return 0xaa after it. In go-qrl that frame fails, as a static
    // frame does at any depth, so the count of its caller comes back: 0x400.
    const descent = '600035a061040014610023576001016000526040600060406000305afa5060406000f35b'
    const after = '5060aa60005260406000f3'

    for (const attempt of ['6000600060006000600160f66000f1', '600060006000f0']) {
      const stateManager = new stateQrl.QRLStateManager()
      const contract = address(19)
      await stateManager.putCode(contract, hexToBytes(`0x${descent}${attempt}${after}`))

      const result = await new qrl.QRLEVM({ stateManager }).runCall({
        to: contract,
        gasLimit: 10_000_000_000_000n,
        // The destination of a transaction is warm.
        warmedAccounts: [contract],
      })

      // The gas go-qrl uses.
      assert.isUndefined(result.exceptionError)
      assert.strictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), 0x400n)
      assert.strictEqual(result.gasUsed, 1152833n)
    }
  })

  it('limits QRL child call gas with the 63/64 rule', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(15)
    const target = address(16)
    await stateManager.putCode(target, new Uint8Array([0x5a, 0x00]))
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      gasLimit: 10000n,
      code: new Uint8Array([...callCode(target), 0x00]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(result.gasUsed, 2622n)
  })
})
