export class QRLRunTxError extends Error {
  public readonly code: string
  /** The error the signature of the transaction was refused with, where it was. */
  public readonly cause?: unknown

  public constructor(code: string, message: string, options: { cause?: unknown } = {}) {
    super(message)
    this.name = 'QRLRunTxError'
    this.code = code
    this.cause = options.cause
  }
}

export function qrlRunTxError(
  code: string,
  message: string,
  options: { cause?: unknown } = {},
): QRLRunTxError {
  return new QRLRunTxError(code, message, options)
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
