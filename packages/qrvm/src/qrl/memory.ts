import { VMError } from './errors.ts'
import { Uint512, WORD_BYTES } from './uint512.ts'

export class Memory {
  // The buffer is kept larger than the memory in use. Memory that grows a word
  // at a time would otherwise be copied each time it grows.
  private store = new Uint8Array(0)
  private size = 0

  public length(): number {
    return this.size
  }

  public resize(size: number): void {
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new VMError(`Invalid QRL memory size=${size}`)
    }
    const alignedSize = alignMemorySize(size)
    if (alignedSize <= this.size) {
      return
    }
    if (alignedSize > this.store.length) {
      const next = new Uint8Array(Math.max(alignedSize, this.store.length * 2))
      next.set(this.store.subarray(0, this.size))
      this.store = next
    }
    this.size = alignedSize
  }

  public getCopy(offset: number, size: number): Uint8Array {
    this.assertRange(offset, size)
    if (size === 0) {
      return new Uint8Array(0)
    }
    this.resize(offset + size)
    return new Uint8Array(this.store.subarray(offset, offset + size))
  }

  public getWord(offset: number): Uint512 {
    return Uint512.fromBytes(this.getCopy(offset, WORD_BYTES))
  }

  public set(offset: number, size: number, value: Uint8Array): void {
    this.assertRange(offset, size)
    if (value.length < size) {
      throw new VMError('QRL memory write value is shorter than size')
    }
    if (size === 0) {
      // An empty write touches no memory, whatever its offset is.
      return
    }
    this.resize(offset + size)
    this.store.set(value.subarray(0, size), offset)
  }

  public setWord(offset: number, value: Uint512): void {
    this.set(offset, WORD_BYTES, value.toBytes64())
  }

  public setByte(offset: number, value: Uint512): void {
    this.set(offset, 1, new Uint8Array([Number(value.toBigInt() & 0xffn)]))
  }

  private assertRange(offset: number, size: number): void {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0) {
      throw new VMError(`Invalid QRL memory range offset=${offset} size=${size}`)
    }
  }
}

function alignMemorySize(size: number): number {
  if (size === 0) {
    return 0
  }
  return Math.ceil(size / WORD_BYTES) * WORD_BYTES
}
