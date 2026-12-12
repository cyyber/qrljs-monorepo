import { bytesToHex, equalsBytes, hexToBytes } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl as stateQrl } from '../../src/index.ts'

import type { PrefixedHexString } from '@theqrl/util'

describe('QRLAccount', () => {
  it('creates an empty QRL account with QRL empty hashes', () => {
    const account = stateQrl.QRLAccount.empty()

    assert.strictEqual(account.nonce, 0n)
    assert.strictEqual(account.balance, 0n)
    assert.isTrue(equalsBytes(account.storageRoot, stateQrl.QRL_EMPTY_ROOT_HASH))
    assert.isTrue(equalsBytes(account.codeHash, stateQrl.QRL_EMPTY_CODE_HASH))
    assert.isTrue(account.isEmpty())
    // go-qrl's types.EmptyRootHash and types.EmptyCodeHash.
    assert.strictEqual(
      bytesToHex(stateQrl.QRL_EMPTY_ROOT_HASH),
      `0x${'a088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc6'}${'29084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e'}`,
    )
    assert.strictEqual(
      bytesToHex(stateQrl.QRL_EMPTY_CODE_HASH),
      `0x${'0eab42de4c3ceb9235fc91acffe746b29c29a8c366b7c60e4e67c466f36a4304'}${'c00fa9caf9d87976ba469bcbe06713b435f091ef2769fb160cdab33d3670680e'}`,
    )
  })

  it('rejects invalid nonce and balance values', () => {
    assert.throws(() => new stateQrl.QRLAccount({ nonce: -1 }))
    assert.throws(() => new stateQrl.QRLAccount({ nonce: stateQrl.QRL_STATE_NONCE_MAX + 1n }))
    assert.throws(() => new stateQrl.QRLAccount({ balance: -1n }))
  })

  it('enforces 64-byte root and code hash values', () => {
    assert.throws(() => new stateQrl.QRLAccount({ storageRoot: new Uint8Array(63) }))
    assert.throws(() => new stateQrl.QRLAccount({ storageRoot: new Uint8Array(32) }))
    assert.throws(() => new stateQrl.QRLAccount({ codeHash: new Uint8Array(65) }))
    assert.throws(() => new stateQrl.QRLAccount({ codeHash: new Uint8Array(32) }))
  })

  it('defensively copies byte array inputs and outputs', () => {
    const codeHash = hexToBytes(`0x${'11'.repeat(64)}` as PrefixedHexString)
    const account = new stateQrl.QRLAccount({ codeHash })

    codeHash[0] = 0xff
    assert.strictEqual(account.codeHash[0], 0x11)

    const returned = account.codeHash
    returned[0] = 0xee
    assert.strictEqual(account.codeHash[0], 0x11)
  })

  it('clones and creates modified copies without mutating the original', () => {
    const account = new stateQrl.QRLAccount({ nonce: 1, balance: 2n })
    const clone = account.clone()
    const modified = account.with({ nonce: 3 })

    assert.notStrictEqual(clone, account)
    assert.strictEqual(clone.nonce, 1n)
    assert.strictEqual(modified.nonce, 3n)
    assert.strictEqual(account.nonce, 1n)
  })
})
