import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

describe('QRLEVM public API', () => {
  it('runCall loads code from the target account', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const target = address(1)
    await stateManager.putCode(
      target,
      new Uint8Array([0x60, 0x2a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]),
    )
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCall({ to: target })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.returnValue.length, 64)
    assert.strictEqual(result.returnValue[63], 0x2a)
  })

  it('runCall supports explicit code while preserving target address context', async () => {
    const target = address(2)
    const evm = new qrl.QRLEVM()

    const result = await evm.runCall({
      to: target,
      code: new Uint8Array([0x30, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.returnValue, target.toBytes())
  })

  it('QRLMessage defensively copies data, code, and previous return data', () => {
    const data = new Uint8Array([1])
    const code = new Uint8Array([2])
    const returnData = new Uint8Array([3])
    const message = new qrl.QRLMessage({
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
