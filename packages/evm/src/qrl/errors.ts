export class VMError extends Error {
  public constructor(message: string) {
    super(message)
    this.name = 'VMError'
  }
}

export class VMRevert extends VMError {
  public readonly returnValue: Uint8Array

  public constructor(returnValue: Uint8Array) {
    super('QRL execution reverted')
    this.returnValue = new Uint8Array(returnValue)
  }
}
