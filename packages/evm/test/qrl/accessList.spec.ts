import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function key(byte: number): Uint8Array {
  return new Uint8Array(64).fill(byte)
}

describe('QRLAccessList', () => {
  it('holds the accounts and the storage slots added to it', () => {
    const accessList = new qrl.QRLAccessList()

    accessList.addAccount(address(1))
    accessList.addSlot(address(1), key(2))

    assert.isTrue(accessList.hasAccount(address(1)))
    assert.isFalse(accessList.hasAccount(address(2)))
    assert.isTrue(accessList.hasSlot(address(1), key(2)))
    assert.isFalse(accessList.hasSlot(address(1), key(3)))
    assert.isFalse(accessList.hasSlot(address(2), key(2)))
  })

  it('undoes the additions made since a snapshot', () => {
    const accessList = new qrl.QRLAccessList()
    accessList.addAccount(address(1))
    accessList.addSlot(address(1), key(2))
    const snapshot = accessList.snapshot()

    // What was there before the snapshot stays, added again or not.
    accessList.addAccount(address(1))
    accessList.addAccount(address(3))
    accessList.addSlot(address(1), key(4))
    accessList.revertTo(snapshot)

    assert.isTrue(accessList.hasAccount(address(1)))
    assert.isTrue(accessList.hasSlot(address(1), key(2)))
    assert.isFalse(accessList.hasAccount(address(3)))
    assert.isFalse(accessList.hasSlot(address(1), key(4)))
  })
})
