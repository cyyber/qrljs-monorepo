/** What a QRL blockchain refuses to do, with the reason as its code. */
export class BlockchainError extends Error {
  public readonly code: string

  public constructor(code: string, message: string) {
    super(message)
    this.name = 'BlockchainError'
    this.code = code
  }
}

export function blockchainError(code: string, message: string): BlockchainError {
  return new BlockchainError(code, message)
}
