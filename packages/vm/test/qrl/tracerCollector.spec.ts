import { qrl as evmQrl } from '@theqrl/evm'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { createStructLogCollector } from '../../src/qrl/tracer.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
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
  const collector = createStructLogCollector(config)
  for (const event of FEED) {
    if (event.kind === 'step') {
      collector.listener.step!({
        pc: event.pc!,
        opcode: 0x01,
        depth: event.depth!,
        gasLeft: event.gasLeft!,
        stack: () => {
          if (counters !== undefined) {
            counters.stackReads += 1
          }
          return [evmQrl.QRLUint512.fromBigInt(1n)]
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
  return collector.finish(
    { gasUsed: ROOT_GAS.gasUsed, returnValue: new Uint8Array(0), failed: false },
    ROOT_GAS,
  )
}

describe('structLog collector truncation', () => {
  it('keeps nested-frame gas costs identical to the full trace for every limit', () => {
    const full = runFeed({ disableStack: true })
    const fullCosts = full.structLogs.map((log) => log.gasCost)

    for (let limit = 1; limit <= FEED.filter((e) => e.kind === 'step').length; limit++) {
      const limited = runFeed({ disableStack: true, limit })
      assert.lengthOf(limited.structLogs, Math.min(limit, fullCosts.length))
      assert.deepEqual(
        limited.structLogs.map((log) => log.gasCost),
        fullCosts.slice(0, limit),
        `costs diverged for limit ${limit}`,
      )
    }
  })

  it('stops reading stack and memory once the limit is reached', () => {
    const counters = { stackReads: 0, memoryReads: 0 }
    const trace = runFeed({ enableMemory: true, limit: 2 }, counters)

    assert.lengthOf(trace.structLogs, 2)
    assert.strictEqual(counters.stackReads, 2)
    assert.strictEqual(counters.memoryReads, 2)
  })
})
