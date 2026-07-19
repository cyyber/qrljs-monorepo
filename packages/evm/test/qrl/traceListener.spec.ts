import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function pushAddress(addr: utilQrl.QRLAddress): number[] {
  return [0x9f, ...addr.toBytes()]
}

// CALL(gas, target, 0, args=[], ret=[]); STOP
function callCode(target: utilQrl.QRLAddress): number[] {
  return [0x5f, 0x5f, 0x5f, 0x5f, 0x5f, ...pushAddress(target), 0x61, 0x10, 0x00, 0xf1, 0x00]
}

// CODECOPY the trailing initCode into memory, CREATE it, STOP.
function createCode(initCode: number[]): number[] {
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
  const after = [0x00]
  prefix[3] = prefix.length + after.length
  return [...prefix, ...after, ...initCode]
}

interface RecordedFrame {
  type: 'enter' | 'exit'
  kind?: string
  depth?: number
  createdAddress?: string
}

function recordingListener() {
  const frames: RecordedFrame[] = []
  const steps: Array<{ pc: number; opcode: number; depth: number }> = []
  const listener: qrl.QRLTraceListener = {
    enterFrame: (frame) => {
      frames.push({ type: 'enter', kind: frame.kind, depth: frame.depth })
    },
    exitFrame: (frame) => {
      frames.push({ type: 'exit', createdAddress: frame.createdAddress?.toString() })
    },
    step: (step) => {
      steps.push({ pc: step.pc, opcode: step.opcode, depth: step.depth })
    },
  }
  return { frames, steps, listener }
}

describe('QRL trace listener', () => {
  it('emits steps with pc, opcode, depth, and a lazy stack snapshot', async () => {
    const steps: Array<{ pc: number; opcode: number; stackDepth: number; code: number[] }> = []
    const evm = new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
      traceListener: {
        step: (step) =>
          steps.push({
            pc: step.pc,
            opcode: step.opcode,
            stackDepth: step.stack().length,
            code: [...step.code],
          }),
      },
    })

    // PUSH1 0x2a; PUSH0; MSTORE; STOP
    const result = await evm.runCode({
      to: address(1),
      code: new Uint8Array([0x60, 0x2a, 0x5f, 0x52, 0x00]),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(
      steps.map((step) => [step.pc, step.opcode, step.stackDepth, step.code]),
      [
        [0, 0x60, 0, [0x60, 0x2a, 0x5f, 0x52, 0x00]],
        [2, 0x5f, 1, [0x60, 0x2a, 0x5f, 0x52, 0x00]],
        [3, 0x52, 2, [0x60, 0x2a, 0x5f, 0x52, 0x00]],
        [4, 0x00, 0, [0x60, 0x2a, 0x5f, 0x52, 0x00]],
      ],
    )
  })

  it('emits enter/exit frames around a nested call', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const callee = address(5)
    await stateManager.putCode(callee, new Uint8Array([0x00]))
    const { frames, steps, listener } = recordingListener()
    const evm = new qrl.QRLEVM({ stateManager, traceListener: listener })

    const result = await evm.runCode({
      to: address(6),
      code: new Uint8Array(callCode(callee)),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(frames, [
      { type: 'enter', kind: 'call', depth: 1 },
      { type: 'exit', createdAddress: undefined },
    ])
    // Steps from both depths were observed.
    assert.isTrue(steps.some((step) => step.depth === 0))
    assert.isTrue(steps.some((step) => step.depth === 1))
  })

  it('emits enter/exit frames with the created address for a nested create', async () => {
    const { frames, listener } = recordingListener()
    const evm = new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
      traceListener: listener,
    })

    // Init code returning one zero byte of runtime.
    const result = await evm.runCode({
      to: address(7),
      code: new Uint8Array(createCode([0x60, 0x01, 0x5f, 0xf3])),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(frames.length, 2)
    assert.deepInclude(frames[0], { type: 'enter', kind: 'create', depth: 1 })
    assert.match(frames[1].createdAddress!, /^Q[0-9a-fA-F]{128}$/)
  })

  it('reports reverting nested frames through exitFrame', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const reverter = address(8)
    await stateManager.putCode(reverter, new Uint8Array([0x5f, 0x5f, 0xfd]))
    const exits: Array<{ failed: boolean }> = []
    const evm = new qrl.QRLEVM({
      stateManager,
      traceListener: {
        exitFrame: (frame) => exits.push({ failed: frame.exceptionError !== undefined }),
      },
    })

    const result = await evm.runCode({
      to: address(9),
      code: new Uint8Array(callCode(reverter)),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(exits, [{ failed: true }])
  })

  it('is unaffected by listeners that throw and keeps gas parity', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const callee = address(10)
    await stateManager.putCode(callee, new Uint8Array([0x00]))
    const code = new Uint8Array(callCode(callee))

    const control = await new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
    }).runCode({ to: address(11), code })
    // Rebuild callee state for the control run comparison.
    const controlState = new stateQrl.QRLStateManager()
    await controlState.putCode(callee, new Uint8Array([0x00]))
    const plain = await new qrl.QRLEVM({ stateManager: controlState }).runCode({
      to: address(11),
      code,
    })

    const traced = await new qrl.QRLEVM({
      stateManager,
      traceListener: {
        enterFrame: () => {
          throw new Error('listener boom')
        },
        exitFrame: () => {
          throw new Error('listener boom')
        },
        step: () => {
          throw new Error('listener boom')
        },
      },
    }).runCode({ to: address(11), code })

    assert.isUndefined(traced.exceptionError)
    assert.strictEqual(traced.gasUsed, plain.gasUsed)
    assert.isUndefined(control.exceptionError)
  })

  it('keeps frames balanced when a nested call throws before executing', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const valueCaller = address(20)
    // valueCaller attempts CALL with value 1 — illegal inside a static frame,
    // which throws BEFORE the nested frame body runs.
    await stateManager.putCode(
      valueCaller,
      new Uint8Array([
        0x5f,
        0x5f,
        0x5f,
        0x5f,
        0x60,
        0x01,
        ...pushAddress(address(21)),
        0x62,
        0x0f,
        0x42,
        0x40,
        0xf1,
        0x00,
      ]),
    )
    let enters = 0
    let exits = 0
    let erroredExits = 0
    const evm = new qrl.QRLEVM({
      stateManager,
      traceListener: {
        enterFrame: () => {
          enters += 1
        },
        exitFrame: (frame) => {
          exits += 1
          if (frame.exceptionError !== undefined) {
            erroredExits += 1
          }
        },
      },
    })

    // STATICCALL into valueCaller from the root frame.
    const result = await evm.runCode({
      to: address(22),
      code: new Uint8Array([
        0x5f,
        0x5f,
        0x5f,
        0x5f,
        ...pushAddress(valueCaller),
        0x62,
        0x0f,
        0x42,
        0x40,
        0xfa,
        0x00,
      ]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(enters, exits)
    assert.strictEqual(enters, 2)
    assert.isAtLeast(erroredExits, 1)
  })

  it('works alongside the console log listener', async () => {
    const CONSOLE = utilQrl.QRL_CONSOLE_LOG_ADDRESS
    // STATICCALL(gas, CONSOLE, args=[0..64), ret=[]); STOP
    const code = new Uint8Array([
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
      0x00,
    ])
    const logs: Uint8Array[] = []
    const { frames, listener } = recordingListener()
    const evm = new qrl.QRLEVM({
      stateManager: new stateQrl.QRLStateManager(),
      consoleLogListener: (input) => logs.push(input),
      traceListener: listener,
    })

    const result = await evm.runCode({ to: address(12), code })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(logs.length, 1)
    assert.deepInclude(frames[0], { type: 'enter', kind: 'staticcall', depth: 1 })
  })
})
