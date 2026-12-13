import { qrl as stateQrl } from '@theqrl/statemanager'
import type { qrl } from '@theqrl/util'

import { Interpreter, type WarmStorageAccess } from './interpreter.ts'
import { type ExecutionContext, Message, defaultExecutionContext } from './message.ts'
import { isPrecompile, runPrecompile } from './precompiles.ts'
import { type ExecutionResult } from './result.ts'
import type { TraceListener } from './trace.ts'

export interface QRVMOptions {
  stateManager?: stateQrl.StateManager
  context?: Partial<ExecutionContext>
  /** Skip the deployed-code size limit (local testing only). */
  allowUnlimitedContractSize?: boolean
  /** Execution observer for tracing; see `TraceListener`. */
  traceListener?: TraceListener
}

export interface RunCodeOptions {
  code: Uint8Array
  data?: Uint8Array
  returnData?: Uint8Array
  caller?: qrl.Address
  to?: qrl.Address
  origin?: qrl.Address
  value?: bigint
  gasLimit?: bigint
  isStatic?: boolean
  context?: Partial<ExecutionContext>
  warmedAccounts?: qrl.Address[]
  warmedStorage?: WarmStorageAccess[]
}

export interface RunCallOptions {
  to: qrl.Address
  caller?: qrl.Address
  origin?: qrl.Address
  data?: Uint8Array
  code?: Uint8Array
  returnData?: Uint8Array
  value?: bigint
  gasLimit?: bigint
  isStatic?: boolean
  context?: Partial<ExecutionContext>
  warmedAccounts?: qrl.Address[]
  warmedStorage?: WarmStorageAccess[]
}

export class QRVM {
  public readonly stateManager: stateQrl.StateManager
  private readonly baseContext: ExecutionContext
  public readonly allowUnlimitedContractSize?: boolean
  private readonly traceListener?: TraceListener

  public constructor(options: QRVMOptions = {}) {
    this.stateManager = options.stateManager ?? new stateQrl.StateManager()
    this.baseContext = {
      ...defaultExecutionContext(),
      ...options.context,
    }
    this.allowUnlimitedContractSize = options.allowUnlimitedContractSize
    this.traceListener = options.traceListener
  }

  public async runCode(options: RunCodeOptions): Promise<ExecutionResult> {
    const to = options.to ?? this.baseContext.address
    const caller = options.caller ?? this.baseContext.caller
    return this.runMessage({
      to,
      caller,
      origin: options.origin,
      data: options.data,
      code: options.code,
      returnData: options.returnData,
      value: options.value,
      gasLimit: options.gasLimit,
      isStatic: options.isStatic,
      context: options.context,
      warmedAccounts: options.warmedAccounts,
      warmedStorage: options.warmedStorage,
    })
  }

  public async runCall(options: RunCallOptions): Promise<ExecutionResult> {
    // A call to the address of a precompile runs it, as a CALL to it does.
    if (options.code === undefined && isPrecompile(options.to)) {
      return this.runPrecompile(options)
    }
    const code = options.code ?? (await this.stateManager.getCode(options.to))
    return this.runMessage({
      ...options,
      caller: options.caller ?? this.baseContext.caller,
      code,
    })
  }

  private runPrecompile(options: RunCallOptions): ExecutionResult {
    const message = new Message({
      caller: options.caller ?? this.baseContext.caller,
      to: options.to,
      data: options.data,
      gasLimit: options.gasLimit,
    })
    if (this.traceListener?.precompile !== undefined) {
      try {
        this.traceListener.precompile({ depth: message.depth, address: message.to })
      } catch {
        // Tracing must never affect execution.
      }
    }
    return runPrecompile(message.to, message.data, message.gasLimit, 0n)
  }

  private async runMessage(
    options: Required<Pick<RunCallOptions, 'to' | 'caller'>> &
      Omit<RunCallOptions, 'to' | 'caller'>,
  ): Promise<ExecutionResult> {
    const context: ExecutionContext = {
      ...this.baseContext,
      ...options.context,
      origin: options.origin ?? this.baseContext.origin,
      caller: options.caller,
      address: options.to,
    }
    const interpreter = new Interpreter({
      stateManager: this.stateManager,
      context,
      warmedAccounts: options.warmedAccounts,
      warmedStorage: options.warmedStorage,
      allowUnlimitedContractSize: this.allowUnlimitedContractSize,
      traceListener: this.traceListener,
    })
    return interpreter.run(
      new Message({
        caller: options.caller,
        to: options.to,
        value: options.value,
        data: options.data,
        code: options.code,
        returnData: options.returnData,
        gasLimit: options.gasLimit,
        isStatic: options.isStatic,
      }),
    )
  }
}
