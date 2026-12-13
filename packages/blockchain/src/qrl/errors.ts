/** What a QRL blockchain refuses to do, with the reason as its code. */
export class QRLBlockchainError extends Error {
  public readonly code: string

  public constructor(code: string, message: string) {
    super(message)
    this.name = 'QRLBlockchainError'
    this.code = code
  }
}

export function qrlBlockchainError(code: string, message: string): QRLBlockchainError {
  return new QRLBlockchainError(code, message)
}
