import { QRLJSErrorWithoutCode } from '@theqrl/util'

export function blockError(message: string): Error {
  return QRLJSErrorWithoutCode(message)
}

/** A block or a header that go-qrl refuses, with the rule it breaks as its code. */
export class BlockValidationError extends Error {
  public readonly code: string

  public constructor(code: string, message: string) {
    super(message)
    this.name = 'BlockValidationError'
    this.code = code
  }
}

export function blockValidationError(code: string, message: string): BlockValidationError {
  return new BlockValidationError(code, message)
}
