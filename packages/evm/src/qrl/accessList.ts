import { bytesToHex, type qrl } from '@theqrl/util'

interface QRLAccessListJournalEntry {
  entries: Set<string>
  entry: string
}

/**
 * EIP-2929 access list of one transaction: the accounts and the storage
 * slots touched so far, which cost less to touch again. An addition is
 * undone when the frame that made it, or one of its callers, fails.
 */
export class QRLAccessList {
  private readonly accounts = new Set<string>()
  private readonly slots = new Set<string>()
  private readonly journal: QRLAccessListJournalEntry[] = []

  public hasAccount(address: qrl.QRLAddress): boolean {
    return this.accounts.has(address.toHex())
  }

  public addAccount(address: qrl.QRLAddress): void {
    this.add(this.accounts, address.toHex())
  }

  public hasSlot(address: qrl.QRLAddress, key: Uint8Array): boolean {
    return this.slots.has(slotOf(address, key))
  }

  public addSlot(address: qrl.QRLAddress, key: Uint8Array): void {
    this.add(this.slots, slotOf(address, key))
  }

  /** Marks the additions made so far, for `revertTo`. */
  public snapshot(): number {
    return this.journal.length
  }

  /** Undoes every addition made since `snapshot`. */
  public revertTo(snapshot: number): void {
    while (this.journal.length > snapshot) {
      const { entries, entry } = this.journal.pop()!
      entries.delete(entry)
    }
  }

  private add(entries: Set<string>, entry: string): void {
    if (!entries.has(entry)) {
      entries.add(entry)
      this.journal.push({ entries, entry })
    }
  }
}

function slotOf(address: qrl.QRLAddress, key: Uint8Array): string {
  return `${address.toHex()}:${bytesToHex(key)}`
}
