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
}

interface RawStep {
  pc: number
  opcode: number
  depth: number
  gasLeft: bigint
  stack?: string[]
}

/**
 * Collects go-qrl-shaped structLogs from the interpreter step hook.
 * `gasCost` is derived by differencing the gas remaining of consecutive
 * steps within the same frame; for the frame's final step it falls back to
 * the remaining gas (an approximation — exact per-opcode dynamic costs are
 * not exposed by the step hook).
 */
export function createStructLogCollector(config: QRLTraceConfig = {}) {
  const steps: RawStep[] = []
  const includeStack = config.disableStack !== true

  const listener: evmQrl.QRLTraceListener = {
    step: (step) => {
      steps.push({
        pc: step.pc,
        opcode: step.opcode,
        depth: step.depth,
        gasLeft: step.gasLeft,
        stack: includeStack
          ? step.stack().map((value) => `0x${value.toBigInt().toString(16)}`)
          : undefined,
      })
    },
  }

  function finish(result: {
    gasUsed: bigint
    returnValue: Uint8Array
    failed: boolean
  }): QRLStructLogTrace {
    const structLogs: QRLStructLog[] = steps.map((step, index) => {
      let gasCost = Number(step.gasLeft)
      for (let next = index + 1; next < steps.length; next++) {
        if (steps[next].depth < step.depth) {
          break
        }
        if (steps[next].depth === step.depth) {
          gasCost = Number(step.gasLeft - steps[next].gasLeft)
          break
        }
      }

      const entry: QRLStructLog = {
        pc: step.pc,
        op: qrlOpcodeName(step.opcode),
        gas: Number(step.gasLeft),
        gasCost,
        depth: step.depth,
      }
      if (step.stack !== undefined) {
        entry.stack = step.stack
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
