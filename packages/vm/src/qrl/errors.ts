export class RunTxError extends Error {
  public readonly code: string
  /** The error the signature of the transaction was refused with, where it was. */
  public readonly cause?: unknown

  public constructor(code: string, message: string, options: { cause?: unknown } = {}) {
    super(message)
    this.name = 'RunTxError'
    this.code = code
    this.cause = options.cause
  }
}

export function runTxError(
  code: string,
  message: string,
  options: { cause?: unknown } = {},
): RunTxError {
  return new RunTxError(code, message, options)
}

/** A block that go-qrl refuses, with the reason as its code. */
export class RunBlockError extends Error {
  public readonly code: string
  /** The transaction that could not be applied, where one could not. */
  public readonly txIndex?: number
  /** The error the transaction was refused with. */
  public readonly cause?: unknown

  public constructor(
    code: string,
    message: string,
    options: { txIndex?: number; cause?: unknown } = {},
  ) {
    super(message)
    this.name = 'RunBlockError'
    this.code = code
    this.txIndex = options.txIndex
    this.cause = options.cause
  }
}

export function runBlockError(
  code: string,
  message: string,
  options: { txIndex?: number; cause?: unknown } = {},
): RunBlockError {
  return new RunBlockError(code, message, options)
}
