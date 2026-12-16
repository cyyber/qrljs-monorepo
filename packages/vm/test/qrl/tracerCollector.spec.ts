import { qrl as qrvmQrl } from '@theqrl/qrvm'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import {
  type TraceFrame,
  createFrameCollector,
  createRawStructLogCollector,
} from '../../src/qrl/tracer.ts'

function address(byte: number): utilQrl.Address {
  return utilQrl.Address.fromBytes(new Uint8Array(64).fill(byte))
}

interface FeedEvent {
  kind: 'step' | 'enter' | 'exit'
  pc?: number
  depth?: number
  gasLeft?: bigint
  gasLimit?: bigint
  gasUsed?: bigint
}

// A synthetic execution with a nested frame: root steps, a child frame
// entered mid-way, and root steps after the child returns.
const FEED: FeedEvent[] = [
  { kind: 'step', pc: 0, depth: 0, gasLeft: 100n },
  { kind: 'step', pc: 2, depth: 0, gasLeft: 97n },
  { kind: 'enter', gasLimit: 50n },
  { kind: 'step', pc: 0, depth: 1, gasLeft: 50n },
  { kind: 'step', pc: 2, depth: 1, gasLeft: 47n },
  { kind: 'step', pc: 4, depth: 1, gasLeft: 45n },
  { kind: 'exit', gasUsed: 46n },
  { kind: 'step', pc: 4, depth: 0, gasLeft: 40n },
  { kind: 'step', pc: 6, depth: 0, gasLeft: 38n },
]

const ROOT_GAS = { gasLimit: 100n, gasUsed: 64n }

function runFeed(
  config: { limit?: number; enableMemory?: boolean; disableStack?: boolean },
  counters?: { stackReads: number; memoryReads: number },
) {
  const collector = createRawStructLogCollector(config)
  for (const event of FEED) {
    if (event.kind === 'step') {
      collector.listener.step!({
        pc: event.pc!,
        opcode: 0x01,
        depth: event.depth!,
        code: new Uint8Array([0x01]),
        gasLeft: event.gasLeft!,
        stack: () => {
          if (counters !== undefined) {
            counters.stackReads += 1
          }
          return [qrvmQrl.Uint512.fromBigInt(1n)]
        },
        memory: () => {
          if (counters !== undefined) {
            counters.memoryReads += 1
          }
          return new Uint8Array(64)
        },
      })
    } else if (event.kind === 'enter') {
      collector.listener.enterFrame!({
        kind: 'call',
        depth: 1,
        from: address(1),
        target: address(2),
        input: new Uint8Array(0),
        value: 0n,
        gasLimit: event.gasLimit!,
      })
    } else {
      collector.listener.exitFrame!({
        returnValue: new Uint8Array(0),
        gasUsed: event.gasUsed!,
      })
    }
  }
  return collector.finish(ROOT_GAS)
}

describe('structLog collector truncation', () => {
  it('exposes unformatted execution data for external tooling', () => {
    const collector = createRawStructLogCollector({ enableMemory: true, limit: 1 })
    collector.listener.step!({
      pc: 7,
      opcode: 0x01,
      depth: 0,
      code: new Uint8Array([0x01]),
      gasLeft: 100n,
      stack: () => [qrvmQrl.Uint512.fromBigInt(42n)],
      memory: () => new Uint8Array([1, 2]),
    })

    assert.deepEqual(collector.finish({ gasLimit: 100n, gasUsed: 3n }), [
      {
        pc: 7,
        opcode: 0x01,
        depth: 0,
        gasLeft: 100n,
        gasCost: 3n,
        stack: [42n],
        memory: new Uint8Array([1, 2]),
      },
    ])
  })

  it('keeps nested-frame gas costs identical to the full trace for every limit', () => {
    const full = runFeed({ disableStack: true })
    const fullCosts = full.map((log) => log.gasCost)

    for (let limit = 1; limit <= FEED.filter((e) => e.kind === 'step').length; limit++) {
      const limited = runFeed({ disableStack: true, limit })
      assert.lengthOf(limited, Math.min(limit, fullCosts.length))
      assert.deepEqual(
        limited.map((log) => log.gasCost),
        fullCosts.slice(0, limit),
        `costs diverged for limit ${limit}`,
      )
    }
  })

  it('takes the cost and the error of the step a frame fails at as they are told', () => {
    const step = (pc: number, depth: number, gasLeft: bigint) => ({
      pc,
      opcode: 0x01,
      depth,
      code: new Uint8Array([0x01]),
      gasLeft,
      stack: () => [],
      memory: () => new Uint8Array(0),
    })
    const collector = createRawStructLogCollector({ disableStack: true })
    collector.listener.step!(step(0, 0, 100n))
    collector.listener.step!(step(2, 0, 97n))
    collector.listener.enterFrame!({
      kind: 'call',
      depth: 1,
      from: address(1),
      target: address(2),
      input: new Uint8Array(0),
      value: 0n,
      gasLimit: 50n,
    })
    collector.listener.step!(step(0, 1, 50n))
    collector.listener.step!(step(1, 1, 47n))
    // The callee fails as an instruction runs: go-qrl has its cost, and no error.
    collector.listener.fault!({ pc: 1, opcode: 0x01, depth: 1, gasCost: 8n })
    collector.listener.exitFrame!({ returnValue: new Uint8Array(0), gasUsed: 50n })
    collector.listener.step!(step(3, 0, 40n))
    // The caller fails for lack of gas, at an instruction it cannot pay for.
    collector.listener.fault!({
      pc: 3,
      opcode: 0x01,
      depth: 0,
      gasCost: 22100n,
      error: 'out of gas',
    })

    const trace = collector.finish({ gasLimit: 100n, gasUsed: 100n })

    assert.deepEqual(
      trace.map((log) => [log.depth, log.pc, log.gasCost, log.error]),
      [
        [0, 0, 3n, undefined],
        [0, 2, 57n, undefined],
        [1, 0, 3n, undefined],
        [1, 1, 8n, undefined],
        [0, 3, 22100n, 'out of gas'],
      ],
    )
    assert.notProperty(trace[3], 'error')
  })

  it('keeps the fault of a step the limit left out from the steps it kept', () => {
    const collector = createRawStructLogCollector({ disableStack: true, limit: 1 })
    for (const [pc, gasLeft] of [
      [0, 100n],
      [2, 97n],
    ] as const) {
      collector.listener.step!({
        pc,
        opcode: 0x01,
        depth: 0,
        code: new Uint8Array([0x01]),
        gasLeft,
        stack: () => [],
        memory: () => new Uint8Array(0),
      })
    }
    collector.listener.fault!({
      pc: 2,
      opcode: 0x01,
      depth: 0,
      gasCost: 22100n,
      error: 'out of gas',
    })

    assert.deepEqual(collector.finish({ gasLimit: 100n, gasUsed: 100n }), [
      {
        pc: 0,
        opcode: 0x01,
        depth: 0,
        gasLeft: 100n,
        gasCost: 3n,
        stack: undefined,
        memory: undefined,
      },
    ])
  })

  it('stops reading stack and memory once the limit is reached', () => {
    const counters = { stackReads: 0, memoryReads: 0 }
    const trace = runFeed({ enableMemory: true, limit: 2 }, counters)

    assert.lengthOf(trace, 2)
    assert.strictEqual(counters.stackReads, 2)
    assert.strictEqual(counters.memoryReads, 2)
  })

  it('records interleaved frame steps and exposes collector failures', () => {
    const root: TraceFrame = {
      kind: 'call' as const,
      depth: 0,
      input: new Uint8Array(0),
      value: 0n,
      gasLimit: 100n,
      steps: [] as Array<{ pc: number }>,
      children: [],
    }
    const collector = createFrameCollector(root)
    collector.listener.step!({
      pc: 7,
      opcode: 0x00,
      depth: 0,
      code: new Uint8Array([0x00]),
      gasLeft: 100n,
      stack: () => [],
      memory: () => new Uint8Array(0),
    })

    assert.deepEqual(root.steps, [{ pc: 7 }])
    assert.deepEqual([...root.code!], [0x00])

    Object.freeze(root.steps)
    collector.listener.step!({
      pc: 8,
      opcode: 0x00,
      depth: 0,
      code: new Uint8Array([0x00]),
      gasLeft: 99n,
      stack: () => [],
      memory: () => new Uint8Array(0),
    })
    assert.isDefined(collector.lastError)
  })
})
