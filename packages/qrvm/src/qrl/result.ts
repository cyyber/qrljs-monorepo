import type { qrl } from '@theqrl/util'

import type { VMError } from './errors.ts'
import type { Stack } from './stack.ts'

export interface ExecutionLog {
  address: qrl.Address
  topics: Uint8Array[]
  data: Uint8Array
}

export interface ExecutionResult {
  returnValue: Uint8Array
  gasUsed: bigint
  gasRemaining: bigint
  gasRefund: bigint
  exceptionError?: VMError
  stack?: Stack
  logs?: ExecutionLog[]
}
