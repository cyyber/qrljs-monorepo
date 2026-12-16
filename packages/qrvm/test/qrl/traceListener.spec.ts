import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.Address {
  return utilQrl.Address.fromBytes(new Uint8Array(64).fill(byte))
}

function pushAddress(addr: utilQrl.Address): number[] {
  return [0x9f, ...addr.toBytes()]
}

// CALL(gas, target, 0, args=[], ret=[]); STOP
function callCode(target: utilQrl.Address): number[] {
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
  const listener: qrl.TraceListener = {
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
    const qrvm = new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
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
    const result = await qrvm.runCode({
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

  it('emits the STOP that ends code which runs off its end', async () => {
    const { steps, listener } = recordingListener()
    const qrvm = new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
      traceListener: listener,
    })

    // PUSH1 0x2a; PUSH0; MSTORE
    const result = await qrvm.runCode({
      to: address(1),
      code: new Uint8Array([0x60, 0x2a, 0x5f, 0x52]),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(steps, [
      { pc: 0, opcode: 0x60, depth: 0 },
      { pc: 2, opcode: 0x5f, depth: 0 },
      { pc: 3, opcode: 0x52, depth: 0 },
      { pc: 4, opcode: 0x00, depth: 0 },
    ])
  })

  it('emits that STOP where a cut-off PUSH leaves the program counter', async () => {
    const { steps, listener } = recordingListener()
    const qrvm = new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
      traceListener: listener,
    })

    // PUSH2 with one of its two bytes
    const result = await qrvm.runCode({ to: address(1), code: new Uint8Array([0x61, 0x01]) })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(steps, [
      { pc: 0, opcode: 0x61, depth: 0 },
      { pc: 3, opcode: 0x00, depth: 0 },
    ])
  })

  it('emits that STOP in a nested frame, and no step for code that is empty', async () => {
    const stateManager = new stateQrl.StateManager()
    const callee = address(5)
    // PUSH0
    await stateManager.putCode(callee, new Uint8Array([0x5f]))
    const nested = recordingListener()
    const withCode = await new qrl.QRVM({ stateManager, traceListener: nested.listener }).runCode({
      to: address(6),
      code: new Uint8Array(callCode(callee)),
    })

    assert.isUndefined(withCode.exceptionError)
    assert.deepEqual(
      nested.steps.filter((step) => step.depth === 1),
      [
        { pc: 0, opcode: 0x5f, depth: 1 },
        { pc: 1, opcode: 0x00, depth: 1 },
      ],
    )

    const toEmpty = recordingListener()
    const withoutCode = await new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
      traceListener: toEmpty.listener,
    }).runCode({ to: address(6), code: new Uint8Array(callCode(callee)) })

    assert.isUndefined(withoutCode.exceptionError)
    assert.deepEqual(
      toEmpty.steps.filter((step) => step.depth === 1),
      [],
    )

    const empty = recordingListener()
    const noCode = await new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
      traceListener: empty.listener,
    }).runCode({ to: address(6), code: new Uint8Array(0) })

    assert.isUndefined(noCode.exceptionError)
    assert.deepEqual(empty.steps, [])
  })

  it('emits enter/exit frames around a nested call', async () => {
    const stateManager = new stateQrl.StateManager()
    const callee = address(5)
    await stateManager.putCode(callee, new Uint8Array([0x00]))
    const { frames, steps, listener } = recordingListener()
    const qrvm = new qrl.QRVM({ stateManager, traceListener: listener })

    const result = await qrvm.runCode({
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
    const qrvm = new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
      traceListener: listener,
    })

    // Init code returning one zero byte of runtime.
    const result = await qrvm.runCode({
      to: address(7),
      code: new Uint8Array(createCode([0x60, 0x01, 0x5f, 0xf3])),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(frames.length, 2)
    assert.deepInclude(frames[0], { type: 'enter', kind: 'create', depth: 1 })
    assert.match(frames[1].createdAddress!, /^Q[0-9a-fA-F]{128}$/)
  })

  it('reports reverting nested frames through exitFrame', async () => {
    const stateManager = new stateQrl.StateManager()
    const reverter = address(8)
    await stateManager.putCode(reverter, new Uint8Array([0x5f, 0x5f, 0xfd]))
    const exits: Array<{ failed: boolean }> = []
    const qrvm = new qrl.QRVM({
      stateManager,
      traceListener: {
        exitFrame: (frame) => exits.push({ failed: frame.exceptionError !== undefined }),
      },
    })

    const result = await qrvm.runCode({
      to: address(9),
      code: new Uint8Array(callCode(reverter)),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(exits, [{ failed: true }])
  })

  it('is unaffected by listeners that throw and keeps gas parity', async () => {
    const stateManager = new stateQrl.StateManager()
    const callee = address(10)
    await stateManager.putCode(callee, new Uint8Array([0x00]))
    const code = new Uint8Array(callCode(callee))

    const control = await new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
    }).runCode({ to: address(11), code })
    // Rebuild callee state for the control run comparison.
    const controlState = new stateQrl.StateManager()
    await controlState.putCode(callee, new Uint8Array([0x00]))
    const plain = await new qrl.QRVM({ stateManager: controlState }).runCode({
      to: address(11),
      code,
    })

    const traced = await new qrl.QRVM({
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
    const stateManager = new stateQrl.StateManager()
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
    const qrvm = new qrl.QRVM({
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
    const result = await qrvm.runCode({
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

  it('observes calls to empty accounts without changing their execution', async () => {
    const target = address(23)
    // STATICCALL(gas, target, args=[0..64), ret=[]); STOP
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
      ...pushAddress(target),
      0x61,
      0x10,
      0x00,
      0xfa,
      0x00,
    ])
    const { frames, listener } = recordingListener()
    const qrvm = new qrl.QRVM({
      stateManager: new stateQrl.StateManager(),
      traceListener: listener,
    })

    const result = await qrvm.runCode({ to: address(12), code })

    assert.isUndefined(result.exceptionError)
    assert.deepInclude(frames[0], { type: 'enter', kind: 'staticcall', depth: 1 })
  })
})
