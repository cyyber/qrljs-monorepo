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

  it('tells what go-qrl has of the step a frame fails at before the instruction runs', async () => {
    // Each cost and error is what go-qrl's struct logger has for the same code and gas.
    const cases: Array<[string, number[], bigint, Omit<qrl.TraceFault, 'depth'>]> = [
      [
        'a store with gas for a part of its cost: PUSH1 1; PUSH0; SSTORE',
        [0x60, 0x01, 0x5f, 0x55],
        10000n,
        { pc: 3, opcode: 0x55, gasCost: 22100n, error: 'out of gas' },
      ],
      [
        'the same store with no more gas than the sentry, which has no cost yet',
        [0x60, 0x01, 0x5f, 0x55],
        2000n,
        { pc: 3, opcode: 0x55, gasCost: 0n, error: 'out of gas' },
      ],
      [
        'ADD on an empty stack',
        [0x01],
        10000n,
        { pc: 0, opcode: 0x01, gasCost: 3n, error: 'stack underflow (0 <=> 2)' },
      ],
      [
        'ADD on an empty stack with too little gas as well: the stack comes first',
        [0x01],
        1n,
        { pc: 0, opcode: 0x01, gasCost: 3n, error: 'stack underflow (0 <=> 2)' },
      ],
      [
        'DUP3 on two items',
        [0x5f, 0x5f, 0xa2],
        10000n,
        { pc: 2, opcode: 0xa2, gasCost: 3n, error: 'stack underflow (2 <=> 3)' },
      ],
      [
        'PUSH0 on a full stack',
        [...new Array<number>(1024).fill(0x5f), 0x5f],
        10000n,
        { pc: 1024, opcode: 0x5f, gasCost: 2n, error: 'stack limit reached 1024 (1023)' },
      ],
      [
        'PUSH1 with less gas than its fixed cost',
        [0x60, 0x01],
        2n,
        { pc: 0, opcode: 0x60, gasCost: 3n, error: 'out of gas' },
      ],
      [
        'memory that is too much to pay for: PUSH1 1; PUSH3 0x0fffff; MSTORE',
        [0x60, 0x01, 0x62, 0x0f, 0xff, 0xff, 0x52],
        10000n,
        { pc: 6, opcode: 0x52, gasCost: 573510n, error: 'out of gas' },
      ],
      [
        'memory that 64 bits cannot count: PUSH9 2^64; MLOAD',
        [0x68, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0x51],
        10000n,
        { pc: 10, opcode: 0x51, gasCost: 3n, error: 'gas uint64 overflow' },
      ],
      [
        'a copy of the code of an account that is not warm: 100 + 2500 + 3 + 3',
        [0x60, 0x20, 0x5f, 0x5f, 0x60, 0xaa, 0x3c],
        1000n,
        { pc: 6, opcode: 0x3c, gasCost: 2606n, error: 'out of gas' },
      ],
      [
        'a call with value to a new account, with the gas it asks for: 0xffff',
        [0x5f, 0x5f, 0x5f, 0x5f, 0x60, 0x01, 0x60, 0xaa, 0x61, 0xff, 0xff, 0xf1],
        10000n,
        { pc: 11, opcode: 0xf1, gasCost: 102135n, error: 'out of gas' },
      ],
      [
        'init code over the limit: PUSH2 49153; PUSH0; PUSH0; CREATE',
        [0x61, 0xc0, 0x01, 0x5f, 0x5f, 0xf0],
        1000000n,
        { pc: 5, opcode: 0xf0, gasCost: 32000n, error: 'out of gas' },
      ],
    ]

    for (const [name, code, gasLimit, fault] of cases) {
      const faults: qrl.TraceFault[] = []
      const result = await new qrl.QRVM({
        stateManager: new stateQrl.StateManager(),
        traceListener: { fault: (told) => faults.push(told) },
      }).runCode({ to: address(1), code: new Uint8Array(code), gasLimit })

      assert.isDefined(result.exceptionError, name)
      assert.deepEqual(faults, [{ depth: 0, ...fault }], name)
    }
  })

  it('tells the cost alone of an instruction that fails as it runs', async () => {
    const cases: Array<[string, number[], Omit<qrl.TraceFault, 'depth'>]> = [
      ['a jump to no JUMPDEST', [0x60, 0x03, 0x56, 0x00], { pc: 2, opcode: 0x56, gasCost: 8n }],
      ['INVALID', [0xfe], { pc: 0, opcode: 0xfe, gasCost: 0n }],
      ['no instruction', [0x0c], { pc: 0, opcode: 0x0c, gasCost: 0n }],
      [
        'a copy of return data there is none of: PUSH1 5; PUSH0; PUSH0; RETURNDATACOPY',
        [0x60, 0x05, 0x5f, 0x5f, 0x3e],
        { pc: 4, opcode: 0x3e, gasCost: 9n },
      ],
    ]

    for (const [name, code, fault] of cases) {
      const faults: qrl.TraceFault[] = []
      const result = await new qrl.QRVM({
        stateManager: new stateQrl.StateManager(),
        traceListener: { fault: (told) => faults.push(told) },
      }).runCode({ to: address(1), code: new Uint8Array(code), gasLimit: 10000n })

      assert.isDefined(result.exceptionError, name)
      assert.deepEqual(faults, [{ depth: 0, ...fault }], name)
      assert.notProperty(faults[0], 'error', name)
    }
  })

  it('tells of a static frame what it had paid for what it may not do', async () => {
    // What each callee does, and what go-qrl has as the cost of doing it.
    const cases: Array<[string, number[], Omit<qrl.TraceFault, 'depth'>]> = [
      [
        'a store: PUSH1 1; PUSH1 5; SSTORE',
        [0x60, 0x01, 0x60, 0x05, 0x55],
        { pc: 4, opcode: 0x55, gasCost: 22100n },
      ],
      [
        'a log: PUSH1 2; PUSH1 1; PUSH1 64; PUSH0; LOG2',
        [0x60, 0x02, 0x60, 0x01, 0x60, 0x40, 0x5f, 0xc2],
        { pc: 7, opcode: 0xc2, gasCost: 1640n },
      ],
      [
        // 100 + 2500 + 9000 + 25000, and the 4096 it hands over.
        'a call with value to a new account that asks for 0x1000 gas',
        [0x5f, 0x5f, 0x5f, 0x5f, 0x60, 0x01, 0x60, 0xcc, 0x61, 0x10, 0x00, 0xf1],
        { pc: 11, opcode: 0xf1, gasCost: 40696n },
      ],
    ]

    for (const [name, calleeCode, fault] of cases) {
      const stateManager = new stateQrl.StateManager()
      const callee = address(5)
      await stateManager.putCode(callee, new Uint8Array(calleeCode))
      const told: Array<qrl.TraceFault | 'exit'> = []
      const result = await new qrl.QRVM({
        stateManager,
        traceListener: {
          fault: (one) => told.push(one),
          exitFrame: () => told.push('exit'),
        },
      }).runCode({
        to: address(6),
        // STATICCALL(1000000, callee, args=[], ret=[]); STOP
        code: new Uint8Array([
          0x5f,
          0x5f,
          0x5f,
          0x5f,
          ...pushAddress(callee),
          0x62,
          0x0f,
          0x42,
          0x40,
          0xfa,
          0x00,
        ]),
      })

      // The frame that called goes on. The fault comes before the frame it is of exits.
      assert.isUndefined(result.exceptionError, name)
      const index = told.findIndex((one) => one !== 'exit')
      assert.deepEqual(told[index], { depth: 1, ...fault }, name)
      assert.strictEqual(told[index + 1], 'exit', name)
      assert.lengthOf(
        told.filter((one) => one !== 'exit'),
        1,
        name,
      )
    }
  })

  it('tells no fault of a frame that reverts or ends well', async () => {
    for (const code of [[0x5f, 0x5f, 0xfd], [0x60, 0x01, 0x00], [0x60, 0x01], []]) {
      const faults: qrl.TraceFault[] = []
      await new qrl.QRVM({
        stateManager: new stateQrl.StateManager(),
        traceListener: { fault: (told) => faults.push(told) },
      }).runCode({ to: address(1), code: new Uint8Array(code) })

      assert.deepEqual(faults, [])
    }
  })

  it('fails the same whether or not a listener is told of the fault, or throws', async () => {
    // PUSH1 1; PUSH0; SSTORE
    const code = new Uint8Array([0x60, 0x01, 0x5f, 0x55])
    const run = (traceListener?: qrl.TraceListener) =>
      new qrl.QRVM({ stateManager: new stateQrl.StateManager(), traceListener }).runCode({
        to: address(1),
        code,
        gasLimit: 10000n,
      })

    const plain = await run()
    const traced = await run({
      fault: () => {
        throw new Error('listener boom')
      },
    })

    assert.strictEqual(plain.exceptionError?.message, 'QRL out of gas')
    assert.strictEqual(traced.exceptionError?.message, plain.exceptionError?.message)
    assert.strictEqual(traced.gasUsed, plain.gasUsed)
    assert.strictEqual(traced.gasRemaining, plain.gasRemaining)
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
