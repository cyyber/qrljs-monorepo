import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.Address {
  return utilQrl.Address.fromBytes(new Uint8Array(64).fill(byte))
}

describe('QRVM public API', () => {
  it('runCall loads code from the target account', async () => {
    const stateManager = new stateQrl.StateManager()
    const target = address(1)
    await stateManager.putCode(
      target,
      new Uint8Array([0x60, 0x2a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]),
    )
    const qrvm = new qrl.QRVM({ stateManager })

    const result = await qrvm.runCall({ to: target })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.returnValue.length, 64)
    assert.strictEqual(result.returnValue[63], 0x2a)
  })

  it('runCall runs the precompile at the target address', async () => {
    const identity = new Uint8Array(64)
    identity[63] = 0x04
    const seen: string[] = []
    const qrvm = new qrl.QRVM({
      traceListener: { precompile: (frame) => seen.push(`${frame.depth}:${frame.address}`) },
    })

    const result = await qrvm.runCall({
      to: utilQrl.Address.fromBytes(identity),
      data: new Uint8Array([0x2a, 0x2b]),
      gasLimit: 9000n,
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.returnValue, new Uint8Array([0x2a, 0x2b]))
    assert.strictEqual(result.gasUsed, 18n)
    assert.strictEqual(result.gasRemaining, 8982n)
    assert.deepEqual(seen, [`0:${utilQrl.Address.fromBytes(identity)}`])

    // Without the gas for it the call fails and keeps what it was given.
    const failed = await qrvm.runCall({
      to: utilQrl.Address.fromBytes(identity),
      data: new Uint8Array([0x2a, 0x2b]),
      gasLimit: 17n,
    })

    assert.isDefined(failed.exceptionError)
    assert.strictEqual(failed.gasUsed, 17n)
  })

  it('runCall supports explicit code while preserving target address context', async () => {
    const target = address(2)
    const qrvm = new qrl.QRVM()

    const result = await qrvm.runCall({
      to: target,
      code: new Uint8Array([0x30, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.returnValue, target.toBytes())
  })

  it('Message defensively copies data, code, and previous return data', () => {
    const data = new Uint8Array([1])
    const code = new Uint8Array([2])
    const returnData = new Uint8Array([3])
    const message = new qrl.Message({
      caller: address(3),
      to: address(4),
      data,
      code,
      returnData,
    })

    data[0] = 9
    code[0] = 9
    returnData[0] = 9

    assert.deepEqual([...message.data], [1])
    assert.deepEqual([...message.code], [2])
    assert.deepEqual([...message.returnData], [3])
  })
})
