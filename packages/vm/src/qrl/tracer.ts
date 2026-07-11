import type { qrl as evmQrl } from '@theqrl/evm'
import type { qrl } from '@theqrl/util'

import { qrlOpcodeName } from './opcodeNames.ts'

/** go-qrl-compatible structLogs entry. Stack values are 512-bit hex words. */
export interface QRLStructLog {
  pc: number
  op: string
  gas: number
  gasCost: number
  depth: number
  stack?: string[]
  /** 64-byte hex words (go-qrl chunking), present when memory is enabled. */
  memory?: string[]
}

export interface QRLStructLogTrace {
  gas: number
  failed: boolean
  returnValue: string
  structLogs: QRLStructLog[]
}

export interface QRLTraceConfig {
  disableStack?: boolean
  enableMemory?: boolean
  disableStorage?: boolean
  /** Truncate structLogs to the first `limit` entries (go-qrl semantics). */
  limit?: number
}

interface RawStep {
  pc: number
  opcode: number
  depth: number
  gasLeft: bigint
  stack?: string[]
  memory?: string[]
}

interface OpenFrame {
  gasLimit?: bigint
  lastStepIndex?: number
}

/**
 * Collects go-qrl-shaped structLogs from the interpreter step and frame
 * hooks. `depth` is 1-based like go-qrl's tracer output. `gasCost` is
 * derived by differencing the gas remaining of consecutive steps within the
 * same frame; the frame's FINAL step gets its exact cost from the frame's
 * gas accounting (gas left before the op minus the frame's leftover gas).
 */
export function createStructLogCollector(config: QRLTraceConfig = {}) {
  const steps: RawStep[] = []
  const includeStack = config.disableStack !== true
  const includeMemory = config.enableMemory === true
  // Exact cost of each frame's final step, keyed by step index.
  const finalStepCost = new Map<number, bigint>()
  // Root frame is synthesized by the tracer user; nested frames arrive via
  // the enter/exit hooks. Indexed by raw depth.
  const frameStack: OpenFrame[] = [{}]

  const stepLimit = config.limit !== undefined && config.limit > 0 ? config.limit : undefined

  const listener: evmQrl.QRLTraceListener = {
    step: (step) => {
      // Past the limit only a LIGHT record is kept (pc/opcode/depth/gas):
      // the expensive stack/memory snapshots stop — bounding memory like
      // go-qrl — while gas differencing and frame-final detection stay
      // exact for the steps that ARE emitted.
      const beyondLimit = stepLimit !== undefined && steps.length >= stepLimit
      const frame = frameStack[step.depth]
      if (frame !== undefined) {
        frame.lastStepIndex = steps.length
      }
      steps.push({
        pc: step.pc,
        opcode: step.opcode,
        depth: step.depth,
        gasLeft: step.gasLeft,
        stack:
          includeStack && !beyondLimit
            ? step.stack().map((value) => `0x${value.toBigInt().toString(16)}`)
            : undefined,
        memory: includeMemory && !beyondLimit ? memoryWords(step.memory()) : undefined,
      })
    },
    enterFrame: (frame) => {
      frameStack.push({ gasLimit: frame.gasLimit })
    },
    exitFrame: (frame) => {
      const open = frameStack.pop()
      if (
        open?.lastStepIndex !== undefined &&
        open.gasLimit !== undefined &&
        frame.gasUsed <= open.gasLimit
      ) {
        const leftover = open.gasLimit - frame.gasUsed
        finalStepCost.set(open.lastStepIndex, steps[open.lastStepIndex].gasLeft - leftover)
      }
    },
  }

  function finish(
    result: {
      gasUsed: bigint
      returnValue: Uint8Array
      failed: boolean
    },
    rootExecutionGas?: { gasLimit: bigint; gasUsed: bigint },
  ): QRLStructLogTrace {
    const root = frameStack[0]
    if (
      root?.lastStepIndex !== undefined &&
      rootExecutionGas !== undefined &&
      rootExecutionGas.gasUsed <= rootExecutionGas.gasLimit
    ) {
      const leftover = rootExecutionGas.gasLimit - rootExecutionGas.gasUsed
      finalStepCost.set(root.lastStepIndex, steps[root.lastStepIndex].gasLeft - leftover)
    }

    const emitted = stepLimit !== undefined ? steps.slice(0, stepLimit) : steps

    const structLogs: QRLStructLog[] = emitted.map((step, index) => {
      let gasCost = 0
      const exact = finalStepCost.get(index)
      if (exact !== undefined) {
        gasCost = Number(exact)
      } else {
        for (let next = index + 1; next < steps.length; next++) {
          if (steps[next].depth < step.depth) {
            break
          }
          if (steps[next].depth === step.depth) {
            gasCost = Number(step.gasLeft - steps[next].gasLeft)
            break
          }
        }
      }

      const entry: QRLStructLog = {
        pc: step.pc,
        op: qrlOpcodeName(step.opcode),
        gas: Number(step.gasLeft),
        gasCost,
        // go-qrl's public tracer output is 1-based.
        depth: step.depth + 1,
      }
      if (step.stack !== undefined) {
        entry.stack = step.stack
      }
      if (step.memory !== undefined) {
        entry.memory = step.memory
      }
      return entry
    })

    return {
      gas: Number(result.gasUsed),
      failed: result.failed,
      returnValue: bytesToUnprefixedHex(result.returnValue),
      structLogs,
    }
  }

  return { listener, finish }
}

function memoryWords(memory: Uint8Array): string[] {
  // go-qrl serializes memory in 64-byte chunks (the QRL VM word size).
  const words: string[] = []
  for (let offset = 0; offset < memory.length; offset += 64) {
    words.push(bytesToUnprefixedHex(memory.slice(offset, offset + 64)).padEnd(128, '0'))
  }
  return words
}

/** One node of the call tree produced by the frame collector. */
export interface QRLTraceFrame {
  kind: 'call' | 'staticcall' | 'delegatecall' | 'create' | 'create2'
  depth: number
  from?: qrl.QRLAddress
  target?: qrl.QRLAddress
  createdAddress?: qrl.QRLAddress
  input: Uint8Array
  value: bigint
  gasLimit: bigint
  returnValue?: Uint8Array
  gasUsed?: bigint
  errorMessage?: string
  /** pc of the last step executed inside this frame (revert point on failure). */
  lastPc?: number
  children: QRLTraceFrame[]
}

/**
 * Builds the call tree for one execution. The root frame is synthesized by
 * the caller (which knows the transaction/call being executed); nested
 * frames come from the interpreter's enter/exit hooks, and `lastPc` tracks
 * the most recent step per frame so a failing frame carries its revert pc.
 */
export function createFrameCollector(root: QRLTraceFrame) {
  const stack: QRLTraceFrame[] = [root]

  const listener: evmQrl.QRLTraceListener = {
    enterFrame: (frame) => {
      const child: QRLTraceFrame = {
        kind: frame.kind,
        depth: frame.depth,
        from: frame.from,
        target: frame.target,
        input: frame.input,
        value: frame.value,
        gasLimit: frame.gasLimit,
        children: [],
      }
      stack[stack.length - 1].children.push(child)
      stack.push(child)
    },
    exitFrame: (frame) => {
      const current = stack.pop()
      if (current === undefined) {
        return
      }
      current.returnValue = frame.returnValue
      current.gasUsed = frame.gasUsed
      current.errorMessage = frame.exceptionError?.message
      current.createdAddress = frame.createdAddress
    },
    step: (step) => {
      const current = stack[stack.length - 1]
      if (current !== undefined) {
        current.lastPc = step.pc
      }
    },
  }

  return { listener, root }
}

function bytesToUnprefixedHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}
