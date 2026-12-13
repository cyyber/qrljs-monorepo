import { bytesToHex, type qrl } from '@theqrl/util'

import { VMError } from './errors.ts'
import { WORD_BYTES } from './uint512.ts'

interface TransientJournalEntry {
  slot: string
  previous: Uint8Array | undefined
}

/**
 * EIP-1153 transient storage: 64-byte values under 64-byte keys, kept per
 * contract for one transaction. A write is undone when the frame that made
 * it, or one of its callers, fails.
 */
export class TransientStorage {
  private readonly values = new Map<string, Uint8Array>()
  private readonly journal: TransientJournalEntry[] = []

  public get(address: qrl.Address, key: Uint8Array): Uint8Array {
    return new Uint8Array(this.values.get(slotOf(address, key)) ?? new Uint8Array(WORD_BYTES))
  }

  public put(address: qrl.Address, key: Uint8Array, value: Uint8Array): void {
    const slot = slotOf(address, key)
    this.journal.push({ slot, previous: this.values.get(slot) })
    this.values.set(slot, new Uint8Array(value))
  }

  /** Marks the writes made so far, for `revertTo`. */
  public snapshot(): number {
    return this.journal.length
  }

  /** Undoes every write made since `snapshot`. */
  public revertTo(snapshot: number): void {
    while (this.journal.length > snapshot) {
      const { slot, previous } = this.journal.pop()!
      if (previous === undefined) {
        this.values.delete(slot)
      } else {
        this.values.set(slot, previous)
      }
    }
  }
}

function slotOf(address: qrl.Address, key: Uint8Array): string {
  if (key.length !== WORD_BYTES) {
    throw new VMError(`Invalid QRL transient storage key length=${key.length}`)
  }
  return `${address.toHex()}:${bytesToHex(key)}`
}
