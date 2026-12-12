import { QRLJSErrorWithoutCode } from '@theqrl/util'

export function qrlBlockError(message: string): Error {
  return QRLJSErrorWithoutCode(message)
}

/** A block or a header that go-qrl refuses, with the rule it breaks as its code. */
export class QRLBlockValidationError extends Error {
  public readonly code: string

  public constructor(code: string, message: string) {
    super(message)
    this.name = 'QRLBlockValidationError'
    this.code = code
  }
}

export function qrlBlockValidationError(code: string, message: string): QRLBlockValidationError {
  return new QRLBlockValidationError(code, message)
}
