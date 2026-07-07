import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

const CONSOLE = utilQrl.QRL_CONSOLE_LOG_ADDRESS

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function pushAddress(addr: utilQrl.QRLAddress): number[] {
  return [0x9f, ...addr.toBytes()]
}

// MSTORE(0, 42) then STATICCALL(gas, CONSOLE, args=[0..64), ret=[]).
function consoleStaticCallCode(after: number[] = [0x00]): number[] {
  return [
    0x60,
    0x2a,
    0x5f,
    0x52,
    0x5f,
    0x5f,
    0x60,
    0x40,
    0x5f,
    ...pushAddress(CONSOLE),
    0x61,
    0x10,
    0x00,
    0xfa,
    ...after,
  ]
}

// CALL(gas, CONSOLE, value, args=[], ret=[]).
function consoleValueCallCode(value: number): number[] {
  return [
    0x5f,
    0x5f,
    0x5f,
    0x5f,
    0x60,
    value,
    ...pushAddress(CONSOLE),
    0x61,
    0x10,
    0x00,
    0xf1,
    0x00,
  ]
}

// CALL(gas, target, 0, args=[], ret=[]).
function callCode(target: utilQrl.QRLAddress): number[] {
  return [0x5f, 0x5f, 0x5f, 0x5f, 0x5f, ...pushAddress(target), 0x61, 0x10, 0x00, 0xf1, 0x00]
}

// CODECOPY the trailing initCode into memory, then CREATE it.
function createCode(initCode: number[], after: number[] = [0x00]): number[] {
  const prefix = [
    0x60,
    initCode.length,
    0x60,
    0x00,
    0x5f,
    0x39,
    0x60,
    initCode.length,
    0x5f,
    0x5f,
    0xf0,
  ]
  prefix[3] = prefix.length + after.length
  return [...prefix, ...after, ...initCode]
}

describe('QRL console log listener', () => {
  it('observes zero-value staticcall calldata without changing execution', async () => {
    const received: Uint8Array[] = []
    const evm = new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
      consoleLogListener: (input) => received.push(new Uint8Array(input)),
    })

    const result = await evm.runCode({
      to: address(1),
      code: new Uint8Array(consoleStaticCallCode()),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(received.length, 1)
    assert.strictEqual(received[0].length, 64)
    assert.strictEqual(received[0][63], 0x2a)
    assert.isTrue(received[0].slice(0, 63).every((byte) => byte === 0))

    // Gas parity: the SAME bytecode without a listener costs exactly the same.
    const control = await new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
    }).runCode({
      to: address(1),
      code: new Uint8Array(consoleStaticCallCode()),
    })

    assert.isUndefined(control.exceptionError)
    assert.strictEqual(result.gasUsed, control.gasUsed)
  })

  it('does not observe value-carrying calls and still transfers the value', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(2)
    await stateManager.setBalance(caller, 10n)
    const received: Uint8Array[] = []
    const evm = new qrl.QRLEVM({
      stateManager,
      consoleLogListener: (input) => received.push(new Uint8Array(input)),
    })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array(consoleValueCallCode(3)),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(received.length, 0)
    assert.strictEqual(await stateManager.getBalance(caller), 7n)
    assert.strictEqual(await stateManager.getBalance(CONSOLE), 3n)
  })

  it('is unaffected by a listener that throws', async () => {
    const evm = new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
      consoleLogListener: () => {
        throw new Error('listener boom')
      },
    })

    const result = await evm.runCode({
      to: address(3),
      code: new Uint8Array(consoleStaticCallCode()),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
  })

  it('observes logs emitted before a revert in the same frame', async () => {
    const received: Uint8Array[] = []
    const evm = new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
      consoleLogListener: (input) => received.push(new Uint8Array(input)),
    })

    const result = await evm.runCode({
      to: address(4),
      code: new Uint8Array(consoleStaticCallCode([0x5f, 0x5f, 0xfd])),
    })

    assert.isDefined(result.exceptionError)
    assert.strictEqual(received.length, 1)
    assert.strictEqual(received[0][63], 0x2a)
  })

  it('observes logs from a contract called by another contract', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const logger = address(5)
    await stateManager.putCode(logger, new Uint8Array(consoleStaticCallCode()))
    const received: Uint8Array[] = []
    const evm = new qrl.QRLEVM({
      stateManager,
      consoleLogListener: (input) => received.push(new Uint8Array(input)),
    })

    const result = await evm.runCode({
      to: address(6),
      code: new Uint8Array(callCode(logger)),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.stack?.pop().toBigInt(), 1n)
    assert.strictEqual(received.length, 1)
    assert.strictEqual(received[0][63], 0x2a)
  })

  it('observes logs from a constructor during a nested create', async () => {
    const received: Uint8Array[] = []
    const evm = new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
      consoleLogListener: (input) => received.push(new Uint8Array(input)),
    })

    const initCode = consoleStaticCallCode([0x5f, 0x5f, 0xf3])
    const result = await evm.runCode({
      to: address(7),
      code: new Uint8Array(createCode(initCode)),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(received.length, 1)
    assert.strictEqual(received[0][63], 0x2a)
  })
})
