import { type VMError, VMGasOverflow, VMOutOfGas } from './errors.ts'
import { baseGas } from './gas.ts'
import type { TraceFault } from './trace.ts'

const STACK_LIMIT = 1024

// The items each instruction takes from the stack and gives to it, as go-qrl
// has them: [first opcode, last opcode, taken, given]. One that is not here
// takes and gives none. DUP and SWAP are added below.
const STACK_USE: ReadonlyArray<readonly [number, number, number, number]> = [
  [0x01, 0x07, 2, 1],
  [0x08, 0x09, 3, 1],
  [0x0a, 0x0b, 2, 1],
  [0x10, 0x14, 2, 1],
  [0x15, 0x15, 1, 1],
  [0x16, 0x18, 2, 1],
  [0x19, 0x19, 1, 1],
  [0x1a, 0x1d, 2, 1],
  [0x1e, 0x1e, 1, 1],
  [0x20, 0x21, 2, 1],
  [0x30, 0x30, 0, 1],
  [0x31, 0x31, 1, 1],
  [0x32, 0x34, 0, 1],
  [0x35, 0x35, 1, 1],
  [0x36, 0x36, 0, 1],
  [0x37, 0x37, 3, 0],
  [0x38, 0x38, 0, 1],
  [0x39, 0x39, 3, 0],
  [0x3a, 0x3a, 0, 1],
  [0x3b, 0x3b, 1, 1],
  [0x3c, 0x3c, 4, 0],
  [0x3d, 0x3d, 0, 1],
  [0x3e, 0x3e, 3, 0],
  [0x3f, 0x40, 1, 1],
  [0x41, 0x48, 0, 1],
  [0x50, 0x50, 1, 0],
  [0x51, 0x51, 1, 1],
  [0x52, 0x53, 2, 0],
  [0x54, 0x54, 1, 1],
  [0x55, 0x55, 2, 0],
  [0x56, 0x56, 1, 0],
  [0x57, 0x57, 2, 0],
  [0x58, 0x5a, 0, 1],
  [0x5c, 0x5c, 1, 1],
  [0x5d, 0x5d, 2, 0],
  [0x5e, 0x5e, 3, 0],
  [0x5f, 0x9f, 0, 1],
  [0xc0, 0xc0, 2, 0],
  [0xc1, 0xc1, 3, 0],
  [0xc2, 0xc2, 4, 0],
  [0xc3, 0xc3, 5, 0],
  [0xc4, 0xc4, 6, 0],
  [0xf0, 0xf0, 3, 1],
  [0xf1, 0xf1, 7, 1],
  [0xf3, 0xf3, 2, 0],
  [0xf4, 0xf4, 6, 1],
  [0xf5, 0xf5, 4, 1],
  [0xfa, 0xfa, 6, 1],
  [0xfd, 0xfd, 2, 0],
]

const TAKEN = new Uint8Array(256)
const GIVEN = new Uint8Array(256)
for (const [first, last, taken, given] of STACK_USE) {
  for (let opcode = first; opcode <= last; opcode++) {
    TAKEN[opcode] = taken
    GIVEN[opcode] = given
  }
}
for (let n = 1; n <= 16; n++) {
  // DUPn reaches n items down and leaves one more.
  TAKEN[0xa0 + n - 1] = n
  GIVEN[0xa0 + n - 1] = n + 1
  // SWAPn reaches n + 1 items down and leaves as many.
  TAKEN[0xb0 + n - 1] = n + 1
  GIVEN[0xb0 + n - 1] = n + 1
}

/** The fewest items go-qrl lets the stack have before an instruction. */
export function minStack(opcode: number): number {
  return TAKEN[opcode]
}

/** The most items go-qrl lets the stack have before an instruction. */
export function maxStack(opcode: number): number {
  return STACK_LIMIT + TAKEN[opcode] - GIVEN[opcode]
}

// What an instruction costs whatever it is given: none for one that is not
// an instruction, which go-qrl lets fail as it runs.
function fixedGas(opcode: number): bigint {
  try {
    return baseGas(opcode)
  } catch {
    return 0n
  }
}

export interface FailedStep {
  opcode: number
  error: VMError
  /** The gas that was left before the instruction. */
  gasLeft: bigint
  /** What the instruction had paid when it failed. */
  gasPaid: bigint
  /** Gas the instruction had for a callee, which it had not yet paid. */
  gasHandedOver: bigint
  /** The items that were on the stack before the instruction. */
  stackLength: number
}

/**
 * What go-qrl says of the step a frame fails at. It looks at the stack
 * first, then at the gas for the fixed cost, then at the gas for the rest of
 * the cost, and only then runs the instruction: so that is the order here,
 * whatever this interpreter came upon first.
 */
export function faultOf(step: FailedStep): Pick<TraceFault, 'gasCost' | 'error'> {
  const fixed = fixedGas(step.opcode)
  const fewest = minStack(step.opcode)
  if (step.stackLength < fewest) {
    return { gasCost: fixed, error: `stack underflow (${step.stackLength} <=> ${fewest})` }
  }
  const most = maxStack(step.opcode)
  if (step.stackLength > most) {
    return { gasCost: fixed, error: `stack limit reached ${step.stackLength} (${most})` }
  }
  if (step.gasLeft < fixed) {
    return { gasCost: fixed, error: 'out of gas' }
  }
  if (step.error instanceof VMGasOverflow) {
    return { gasCost: fixed, error: 'gas uint64 overflow' }
  }
  if (step.error instanceof VMOutOfGas) {
    return { gasCost: fixed + step.error.gasCost, error: 'out of gas' }
  }
  // The instruction failed as it ran: go-qrl had its cost, and all of it paid.
  return { gasCost: step.gasPaid + step.gasHandedOver }
}
