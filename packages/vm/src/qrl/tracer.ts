import type { qrl as qrvmQrl } from '@theqrl/qrvm'
import type { qrl } from '@theqrl/util'

export interface TraceConfig {
  disableStack?: boolean
  enableMemory?: boolean
  disableStorage?: boolean
  /** Truncate structLogs to the first `limit` entries (go-qrl semantics). */
  limit?: number
}

export interface RawStructLog {
  pc: number
  opcode: number
  depth: number
  gasLeft: bigint
  gasCost: bigint
  /** go-qrl's words for the failure of a frame, at the step it fails at. */
  error?: string
  stack?: bigint[]
  memory?: Uint8Array
}

interface CollectedStep extends Omit<RawStructLog, 'gasCost' | 'error'> {}

interface OpenFrame {
  gasLimit?: bigint
  lastStepIndex?: number
  /** Execution continued past the trace limit inside this frame. */
  truncated?: boolean
}

/**
 * Collects raw execution steps from the interpreter step and frame hooks.
 * `gasCost` is derived by differencing the gas remaining of consecutive steps
 * within the same frame; the frame's final step gets its exact cost from the
 * frame's gas accounting, or from what the interpreter tells of the step a
 * frame fails at.
 */
export function createRawStructLogCollector(config: TraceConfig = {}) {
  const steps: CollectedStep[] = []
  const includeStack = config.disableStack !== true
  const includeMemory = config.enableMemory === true
  // Exact cost of each frame's final step, keyed by step index.
  const finalStepCost = new Map<number, bigint>()
  // go-qrl's words for the failure at a frame's final step, keyed likewise.
  const finalStepError = new Map<number, string>()
  // Root frame is synthesized by the tracer user; nested frames arrive via
  // the enter/exit hooks. Indexed by raw depth.
  const frameStack: OpenFrame[] = [{}]

  const stepLimit = config.limit !== undefined && config.limit > 0 ? config.limit : undefined
  // First gas-left seen at each depth AFTER the cutoff: the minimal state
  // needed to compute the exact cost of the last kept step per open frame.
  // Bounded by the call-depth limit, so total collector state stays
  // O(limit + max depth) regardless of how long execution runs.
  const postLimitNextGas = new Map<number, bigint>()

  const listener: qrvmQrl.TraceListener = {
    step: (step) => {
      if (stepLimit !== undefined && steps.length >= stepLimit) {
        // Nothing is recorded past the limit; the frame is marked truncated
        // so exit-time finalization does not treat its last KEPT step as
        // the frame's final instruction.
        const frame = frameStack[step.depth]
        if (frame !== undefined) {
          frame.truncated = true
        }
        if (!postLimitNextGas.has(step.depth)) {
          postLimitNextGas.set(step.depth, step.gasLeft)
        }
        return
      }
      const frame = frameStack[step.depth]
      if (frame !== undefined) {
        frame.lastStepIndex = steps.length
      }
      steps.push({
        pc: step.pc,
        opcode: step.opcode,
        depth: step.depth,
        gasLeft: step.gasLeft,
        stack: includeStack ? step.stack().map((value) => value.toBigInt()) : undefined,
        memory: includeMemory ? step.memory() : undefined,
      })
    },
    fault: (fault) => {
      const frame = frameStack[fault.depth]
      // A frame the limit cut off fails at a step that was not kept.
      if (frame?.lastStepIndex === undefined || frame.truncated === true) {
        return
      }
      finalStepCost.set(frame.lastStepIndex, fault.gasCost)
      if (fault.error !== undefined) {
        finalStepError.set(frame.lastStepIndex, fault.error)
      }
    },
    enterFrame: (frame) => {
      frameStack.push({ gasLimit: frame.gasLimit })
    },
    exitFrame: (frame) => {
      const open = frameStack.pop()
      if (
        open?.lastStepIndex !== undefined &&
        !finalStepCost.has(open.lastStepIndex) &&
        open.truncated !== true &&
        open.gasLimit !== undefined &&
        frame.gasUsed <= open.gasLimit
      ) {
        const leftover = open.gasLimit - frame.gasUsed
        finalStepCost.set(open.lastStepIndex, steps[open.lastStepIndex].gasLeft - leftover)
      }
    },
  }

  function finish(rootExecutionGas?: { gasLimit: bigint; gasUsed: bigint }): RawStructLog[] {
    const root = frameStack[0]
    if (
      root?.lastStepIndex !== undefined &&
      !finalStepCost.has(root.lastStepIndex) &&
      root.truncated !== true &&
      rootExecutionGas !== undefined &&
      rootExecutionGas.gasUsed <= rootExecutionGas.gasLimit
    ) {
      const leftover = rootExecutionGas.gasLimit - rootExecutionGas.gasUsed
      finalStepCost.set(root.lastStepIndex, steps[root.lastStepIndex].gasLeft - leftover)
    }

    return steps.map((step, index) => {
      let gasCost = 0n
      const exact = finalStepCost.get(index)
      if (exact !== undefined) {
        gasCost = exact
      } else {
        let resolved = false
        for (let next = index + 1; next < steps.length; next++) {
          if (steps[next].depth < step.depth) {
            resolved = true
            break
          }
          if (steps[next].depth === step.depth) {
            gasCost = step.gasLeft - steps[next].gasLeft
            resolved = true
            break
          }
        }
        if (!resolved) {
          // The same-depth successor fell past the cutoff; its recorded
          // first gas-left restores the exact difference.
          const nextGas = postLimitNextGas.get(step.depth)
          if (nextGas !== undefined) {
            gasCost = step.gasLeft - nextGas
          }
        }
      }

      const error = finalStepError.get(index)
      return {
        ...step,
        gasCost,
        ...(error !== undefined ? { error } : {}),
      }
    })
  }

  return { listener, finish }
}

/** One node of the call tree produced by the frame collector. */
export interface TraceFrame {
  kind: 'call' | 'staticcall' | 'delegatecall' | 'create' | 'create2'
  depth: number
  from?: qrl.Address
  target?: qrl.Address
  createdAddress?: qrl.Address
  input: Uint8Array
  value: bigint
  gasLimit: bigint
  returnValue?: Uint8Array
  gasUsed?: bigint
  errorMessage?: string
  /** Collector failure, kept separate from the contract execution error. */
  traceError?: string
  /** Bytecode actually executed by this frame, including reverted creations. */
  code?: Uint8Array
  /** Address when this frame executed a native QRL precompile. */
  precompile?: qrl.Address
  /** pc of the last step executed inside this frame (revert point on failure). */
  lastPc?: number
  /** Opcode positions and child frames in execution order. */
  steps: Array<{ pc: number } | TraceFrame>
  children: TraceFrame[]
}

/**
 * Builds the call tree for one execution. The root frame is synthesized by
 * the caller (which knows the transaction/call being executed); nested
 * frames come from the interpreter's enter/exit hooks, and `lastPc` tracks
 * the most recent step per frame so a failing frame carries its revert pc.
 */
export function createFrameCollector(root: TraceFrame) {
  const stack: TraceFrame[] = [root]
  let lastError: Error | undefined

  const listener: qrvmQrl.TraceListener = {
    enterFrame: (frame) => {
      try {
        const child: TraceFrame = {
          kind: frame.kind,
          depth: frame.depth,
          from: frame.from,
          target: frame.target,
          input: frame.input,
          value: frame.value,
          gasLimit: frame.gasLimit,
          code:
            frame.kind === 'create' || frame.kind === 'create2'
              ? new Uint8Array(frame.input)
              : undefined,
          steps: [],
          children: [],
        }
        const parent = stack[stack.length - 1]
        parent.children.push(child)
        parent.steps.push(child)
        stack.push(child)
      } catch (error) {
        lastError = asError(error)
      }
    },
    exitFrame: (frame) => {
      try {
        const current = stack.pop()
        if (current === undefined) {
          return
        }
        current.returnValue = frame.returnValue
        current.gasUsed = frame.gasUsed
        current.errorMessage = frame.exceptionError?.message
        current.createdAddress = frame.createdAddress
      } catch (error) {
        lastError = asError(error)
      }
    },
    step: (step) => {
      try {
        const current = stack[stack.length - 1]
        if (current !== undefined) {
          current.code ??= new Uint8Array(step.code)
          current.lastPc = step.pc
          current.steps.push({ pc: step.pc })
        }
      } catch (error) {
        lastError = asError(error)
      }
    },
    precompile: (frame) => {
      try {
        const current = stack[stack.length - 1]
        if (current !== undefined && current.depth === frame.depth) {
          current.precompile = frame.address
        }
      } catch (error) {
        lastError = asError(error)
      }
    },
  }

  return {
    listener,
    root,
    get lastError(): Error | undefined {
      return lastError
    },
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
