import { VMError } from './errors.ts'
import { Uint512 } from './uint512.ts'

export class Stack {
  private readonly data: Uint512[] = []
  private readonly limit: number

  public constructor(limit = 1024) {
    this.limit = limit
  }

  public push(value: Uint512): void {
    if (this.data.length >= this.limit) {
      throw new VMError('QRL stack overflow')
    }
    this.data.push(Uint512.fromBigInt(value.toBigInt()))
  }

  public pop(): Uint512 {
    const value = this.data.pop()
    if (value === undefined) {
      throw new VMError('QRL stack underflow')
    }
    return value
  }

  public peek(): Uint512 {
    const value = this.data[this.data.length - 1]
    if (value === undefined) {
      throw new VMError('QRL stack underflow')
    }
    return value
  }

  public replaceTop(value: Uint512): void {
    if (this.data.length === 0) {
      throw new VMError('QRL stack underflow')
    }
    this.data[this.data.length - 1] = Uint512.fromBigInt(value.toBigInt())
  }

  public dup(position: number): void {
    if (position < 1 || position > this.data.length) {
      throw new VMError('QRL stack underflow')
    }
    this.push(this.data[this.data.length - position])
  }

  public swap(position: number): void {
    if (position < 1 || position >= this.data.length) {
      throw new VMError('QRL stack underflow')
    }
    const top = this.data.length - 1
    const other = top - position
    const tmp = this.data[top]
    this.data[top] = this.data[other]
    this.data[other] = tmp
  }

  public length(): number {
    return this.data.length
  }

  public values(): Uint512[] {
    return this.data.map((value) => Uint512.fromBigInt(value.toBigInt()))
  }
}
