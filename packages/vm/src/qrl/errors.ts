export class QRLRunTxError extends Error {
  public readonly code: string

  public constructor(code: string, message: string) {
    super(message)
    this.name = 'QRLRunTxError'
    this.code = code
  }
}

export function qrlRunTxError(code: string, message: string): QRLRunTxError {
  return new QRLRunTxError(code, message)
}

/** A block that go-qrl refuses, with the reason as its code. */
export class QRLRunBlockError extends Error {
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
    this.name = 'QRLRunBlockError'
    this.code = code
    this.txIndex = options.txIndex
    this.cause = options.cause
  }
}

export function qrlRunBlockError(
  code: string,
  message: string,
  options: { txIndex?: number; cause?: unknown } = {},
): QRLRunBlockError {
  return new QRLRunBlockError(code, message, options)
}
