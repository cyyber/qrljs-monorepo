import type { qrl } from '@theqrl/util'
import type { VMError } from './errors.ts'
import type { Uint512 } from './uint512.ts'

/**
 * A nested call/create frame entering execution. Emitted by the interpreter
 * for every nested frame; the tracer that drives a top-level execution is
 * expected to synthesize the root frame itself (it knows the transaction or
 * call request it is executing).
 */
export interface TraceFrameEnter {
  kind: 'call' | 'staticcall' | 'delegatecall' | 'create' | 'create2'
  /** Depth of the new frame (root frame is 0). */
  depth: number
  /** The contract that initiated the frame. */
  from: qrl.Address
  /** Call target; for delegatecall this is the code source. */
  target?: qrl.Address
  /** Calldata for calls, init code for creates. */
  input: Uint8Array
  value: bigint
  gasLimit: bigint
}

export interface TraceFrameExit {
  returnValue: Uint8Array
  gasUsed: bigint
  exceptionError?: VMError
  createdAddress?: qrl.Address
}

export interface TraceStep {
  pc: number
  opcode: number
  /** Depth of the executing frame (root frame is 0). */
  depth: number
  /** Bytecode executed by this frame. Shared immutable execution input. */
  code: Uint8Array
  /** Gas remaining before this opcode executes (base cost not yet charged). */
  gasLeft: bigint
  /** Lazy stack snapshot — copies only when called. */
  stack: () => Uint512[]
  /** Lazy memory snapshot — copies only when called. */
  memory: () => Uint8Array
}

export interface TracePrecompile {
  /** Depth of the precompile frame (root frame is 0). */
  depth: number
  address: qrl.Address
}

/**
 * Execution observer for tracing. All callbacks are optional and MUST never
 * affect execution: the interpreter swallows listener errors, attaches no
 * listener-dependent behavior, and keeps gas accounting identical whether a
 * listener is present or not.
 */
export interface TraceListener {
  enterFrame?(frame: TraceFrameEnter): void
  exitFrame?(frame: TraceFrameExit): void
  step?(step: TraceStep): void
  precompile?(frame: TracePrecompile): void
}
