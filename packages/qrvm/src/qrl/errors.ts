export class VMError extends Error {
  public constructor(message: string) {
    super(message)
    this.name = 'VMError'
  }
}

/**
 * The gas does not pay for an instruction. `gasCost` is what go-qrl counts as
 * the part of its cost that depends on what it is given, which a trace has
 * at the step the frame fails at: none where go-qrl cannot work it out.
 */
export class VMOutOfGas extends VMError {
  public readonly gasCost: bigint

  public constructor(gasCost: bigint, message = 'QRL out of gas') {
    super(message)
    this.gasCost = gasCost
  }
}

/** A size of memory that 64 bits cannot hold: go-qrl's "gas uint64 overflow". */
export class VMGasOverflow extends VMError {}

export class VMRevert extends VMError {
  public readonly returnValue: Uint8Array

  public constructor(returnValue: Uint8Array) {
    super('QRL execution reverted')
    this.returnValue = new Uint8Array(returnValue)
  }
}
