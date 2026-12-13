import { keccak_512 } from '@noble/hashes/sha3.js'
import { bytesToHex, equalsBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl as stateQrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

async function assertRejects(action: () => Promise<unknown>): Promise<void> {
  try {
    await action()
  } catch {
    return
  }
  assert.fail('Expected promise to reject')
}

describe('QRLStateManager', () => {
  it('stores, clones, and deletes accounts', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(1)

    assert.isUndefined(await state.getAccount(addr))
    assert.isFalse(await state.accountExists(addr))

    await state.putAccount(addr, new stateQrl.QRLAccount({ nonce: 1, balance: 2n }))
    const account = await state.getAccount(addr)
    assert.strictEqual(account?.nonce, 1n)
    assert.strictEqual(account?.balance, 2n)
    assert.isTrue(await state.accountExists(addr))

    await state.deleteAccount(addr)
    assert.isUndefined(await state.getAccount(addr))
    assert.isFalse(await state.accountExists(addr))
  })

  it('updates balances and nonces with validation', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(2)

    await state.setBalance(addr, 10n)
    await state.addBalance(addr, 5n)
    await state.subBalance(addr, 3n)
    assert.strictEqual(await state.getBalance(addr), 12n)
    await assertRejects(() => state.subBalance(addr, 13n))

    await state.setNonce(addr, 1)
    await state.incrementNonce(addr)
    assert.strictEqual(await state.getNonce(addr), 2n)
    await assertRejects(() => state.setNonce(addr, stateQrl.QRL_STATE_NONCE_MAX + 1n))
  })

  it('gives and takes nothing as go-qrl does', async () => {
    // From go-qrl: the root of a state with an empty account, which has
    // storage, beside one with a balance, and the root after AddBalance of
    // nothing touched the empty one, which go-qrl then drops.
    const empty = address(1)
    const funded = address(2)
    const missing = address(3)
    const slot = new Uint8Array(64)
    slot[63] = 1
    const value = new Uint8Array(64)
    value[63] = 0x2a
    const state = new stateQrl.QRLStateManager()
    await state.putAccount(empty, new stateQrl.QRLAccount())
    await state.putStorage(empty, slot, value)
    await state.setBalance(funded, 5n)
    const withEmpty = `0x${'8506e95b641fc65328bad2190a167dbcc35ca770adfa740d508a93ae09df163c'}${'37ebc110938b6f0f6a14df47ede483b602ec25dec7d9b4e4af510b16fb34474d'}`
    const withoutEmpty = `0x${'8e6f115c71388593666a7ef2cd630b7488f25150ec2a8fb0db08f7e0d117d061'}${'b2a3e88c4cf556e7c2a813367337b36be568657cc89c602ac30aaee89251ddb8'}`

    assert.strictEqual(bytesToHex(await state.getStateRoot()), withEmpty)

    // Nothing given to an account that is not there does not make it, and
    // nothing taken touches no account.
    await state.addBalance(missing, 0n)
    await state.subBalance(missing, 0n)
    await state.subBalance(empty, 0n)
    await state.addBalance(funded, 0n)
    await state.touchAccount(funded)
    await state.cleanupTouchedAccounts()
    assert.isFalse(await state.accountExists(missing))
    assert.isTrue(await state.accountExists(empty))
    assert.strictEqual(await state.getBalance(funded), 5n)
    assert.strictEqual(bytesToHex(await state.getStateRoot()), withEmpty)

    // A touch that is reverted is undone.
    await state.checkpoint()
    await state.addBalance(empty, 0n)
    await state.revert()
    await state.cleanupTouchedAccounts()
    assert.isTrue(await state.accountExists(empty))

    // Touched and then given something, the account is empty no more, and
    // keeps its storage.
    const kept = state.shallowCopy()
    await kept.addBalance(empty, 0n)
    await kept.addBalance(empty, 1n)
    await kept.cleanupTouchedAccounts()
    assert.strictEqual(await kept.getBalance(empty), 1n)
    assert.deepEqual(await kept.getStorage(empty, slot), value)

    // Touched, it is there until the transaction ends, and then dropped with
    // its storage.
    await state.checkpoint()
    await state.addBalance(empty, 0n)
    await state.commit()
    assert.isTrue(await state.accountExists(empty))
    await state.cleanupTouchedAccounts()
    assert.isFalse(await state.accountExists(empty))
    assert.deepEqual(await state.getStorage(empty, slot), new Uint8Array(64))
    assert.strictEqual(bytesToHex(await state.getStateRoot()), withoutEmpty)

    // A state root is of the state without the touched empty accounts.
    const rooted = new stateQrl.QRLStateManager()
    await rooted.putAccount(empty, new stateQrl.QRLAccount())
    await rooted.setBalance(funded, 5n)
    await rooted.addBalance(empty, 0n)
    assert.strictEqual(bytesToHex(await rooted.getStateRoot()), withoutEmpty)
    assert.isFalse(await rooted.accountExists(empty))
  })

  it('goes back to the state of a root', async () => {
    const slot = new Uint8Array(64).fill(1)
    const value = new Uint8Array(64).fill(2)
    const state = new stateQrl.QRLStateManager()
    await state.setBalance(address(1), 5n)
    await state.putStorage(address(1), slot, value)
    const first = await state.getStateRoot()

    await state.setBalance(address(1), 7n)
    await state.setBalance(address(2), 1n)
    await state.putCode(address(2), new Uint8Array([0xfe]))
    await state.clearStorage(address(1))
    const second = await state.getStateRoot()
    assert.notDeepEqual(first, second)
    assert.isTrue(await state.hasStateRoot(first))
    assert.isTrue(await state.hasStateRoot(second))
    assert.isFalse(await state.hasStateRoot(new Uint8Array(64)))

    await state.setStateRoot(first)
    assert.strictEqual(await state.getBalance(address(1)), 5n)
    assert.deepEqual(await state.getStorage(address(1), slot), value)
    assert.isFalse(await state.accountExists(address(2)))
    assert.strictEqual(await state.getCodeSize(address(2)), 0)
    assert.deepEqual(await state.getStateRoot(), first)

    // What is done to the state after is not done to the one that is kept.
    await state.setBalance(address(1), 9n)
    await state.setStateRoot(second)
    assert.strictEqual(await state.getBalance(address(1)), 7n)
    assert.deepEqual(await state.getCode(address(2)), new Uint8Array([0xfe]))
    await state.setStateRoot(first)
    assert.strictEqual(await state.getBalance(address(1)), 5n)

    // A state that no root was taken of is not kept,
    await state.setBalance(address(1), 9n)
    await state.setStateRoot(first)
    assert.strictEqual(await state.getBalance(address(1)), 5n)
    // and there is no going back to an unknown one, or with a checkpoint open.
    let message = ''
    await state.setStateRoot(new Uint8Array(64)).catch((error: Error) => {
      message = error.message
    })
    assert.include(message, 'does not have the state')
    await state.checkpoint()
    message = ''
    await state.setStateRoot(second).catch((error: Error) => {
      message = error.message
    })
    assert.include(message, 'active checkpoint')
    await state.revert()

    // A copy has the states that are kept.
    const copy = state.shallowCopy()
    await copy.setStateRoot(second)
    assert.strictEqual(await copy.getBalance(address(1)), 7n)
    assert.strictEqual(await state.getBalance(address(1)), 5n)
  })

  it('keeps the states a root was taken of last', async () => {
    assert.strictEqual(stateQrl.QRL_STATE_ROOTS_KEPT, 128)
    const roots = async (state: stateQrl.QRLStateManager, count: number) => {
      const taken: Uint8Array[] = []
      for (let balance = 1n; balance <= BigInt(count); balance++) {
        await state.setBalance(address(1), balance)
        taken.push(await state.getStateRoot())
      }
      return taken
    }
    const kept = async (state: stateQrl.QRLStateManager, taken: Uint8Array[]) => {
      const numbers: number[] = []
      for (const [index, root] of taken.entries()) {
        if (await state.hasStateRoot(root)) {
          numbers.push(index + 1)
        }
      }
      return numbers
    }

    const two = new stateQrl.QRLStateManager({ stateRootsKept: 2 })
    const taken = await roots(two, 4)
    assert.deepEqual(await kept(two, taken), [3, 4])
    // Taking the root of a state again keeps it longer.
    await two.setStateRoot(taken[2])
    await two.getStateRoot()
    await two.setBalance(address(1), 5n)
    await two.getStateRoot()
    assert.deepEqual(await kept(two, taken), [3])

    const none = new stateQrl.QRLStateManager({ stateRootsKept: 0 })
    assert.deepEqual(await kept(none, await roots(none, 3)), [])

    const usual = new stateQrl.QRLStateManager()
    assert.deepEqual((await kept(usual, await roots(usual, 130)))[0], 3)

    const all = new stateQrl.QRLStateManager({ stateRootsKept: Number.POSITIVE_INFINITY })
    assert.strictEqual((await kept(all, await roots(all, 130))).length, 130)
  })

  it('stores code defensively and updates the account code hash', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(3)
    const code = new Uint8Array([1, 2, 3])

    await state.putCode(addr, code)
    code[0] = 9

    const stored = await state.getCode(addr)
    assert.deepEqual([...stored], [1, 2, 3])
    assert.strictEqual(await state.getCodeSize(addr), 3)

    stored[0] = 8
    assert.deepEqual([...(await state.getCode(addr))], [1, 2, 3])

    const account = await state.getAccount(addr)
    assert.isTrue(
      equalsBytes(account?.codeHash ?? new Uint8Array(), keccak_512(new Uint8Array([1, 2, 3]))),
    )
  })

  it('stores 64-byte storage values behind 64-byte keys', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(4)
    const key = new Uint8Array(64)
    key[63] = 1
    const value = new Uint8Array(64)
    value[63] = 42

    assert.isTrue(stateQrl.isEmptyQRLStorageValue(await state.getStorage(addr, key)))

    await state.putStorage(addr, key, value)
    value[63] = 1

    const stored = await state.getStorage(addr, key)
    assert.strictEqual(stored[63], 42)
    stored[63] = 2
    assert.strictEqual((await state.getStorage(addr, key))[63], 42)

    await assertRejects(() => state.getStorage(addr, new Uint8Array(63)))
    await assertRejects(() => state.getStorage(addr, new Uint8Array(32)))
    await assertRejects(() => state.putStorage(addr, key, new Uint8Array(32)))
  })

  it('clears storage only for the selected account', async () => {
    const state = new stateQrl.QRLStateManager()
    const key = new Uint8Array(64)
    const value = new Uint8Array(64)
    value[0] = 1

    await state.putStorage(address(5), key, value)
    await state.putStorage(address(6), key, value)
    await state.clearStorage(address(5))

    assert.isTrue(stateQrl.isEmptyQRLStorageValue(await state.getStorage(address(5), key)))
    assert.strictEqual((await state.getStorage(address(6), key))[0], 1)
  })

  it('derives deterministic state and storage roots', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(9)
    const key = new Uint8Array(64)
    const value = new Uint8Array(64)
    key[63] = 1
    value[63] = 2

    const emptyRoot = bytesToHex(await state.getStateRoot())
    await state.setBalance(addr, 10n)
    const balanceRoot = bytesToHex(await state.getStateRoot())
    await state.putStorage(addr, key, value)
    const storageRoot = bytesToHex(await state.getStateRoot())

    assert.strictEqual(emptyRoot, bytesToHex(stateQrl.QRL_EMPTY_ROOT_HASH))
    assert.notStrictEqual(balanceRoot, emptyRoot)
    assert.notStrictEqual(storageRoot, balanceRoot)
    assert.strictEqual(storageRoot, bytesToHex(await state.getStateRoot()))

    const copy = state.shallowCopy()
    assert.strictEqual(bytesToHex(await copy.getStateRoot()), storageRoot)
  })

  it('supports checkpoint commit and revert', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(7)

    await state.setBalance(addr, 1n)
    await state.checkpoint()
    await state.setBalance(addr, 2n)
    await state.revert()
    assert.strictEqual(await state.getBalance(addr), 1n)

    await state.checkpoint()
    await state.setBalance(addr, 3n)
    await state.commit()
    assert.strictEqual(await state.getBalance(addr), 3n)

    await assertRejects(() => state.commit())
    await assertRejects(() => state.revert())
  })

  it('supports nested checkpoints and isolated shallow copies', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(8)

    await state.setBalance(addr, 1n)
    await state.checkpoint()
    await state.setBalance(addr, 2n)
    await state.checkpoint()
    await state.setBalance(addr, 3n)
    await state.revert()
    assert.strictEqual(await state.getBalance(addr), 2n)
    await state.commit()
    assert.strictEqual(await state.getBalance(addr), 2n)

    const copy = state.shallowCopy()
    await copy.setBalance(addr, 9n)
    assert.strictEqual(await state.getBalance(addr), 2n)
    assert.strictEqual(await copy.getBalance(addr), 9n)
  })

  it('reverts account deletion together with code and storage', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(10)
    const key = new Uint8Array(64)
    const value = new Uint8Array(64)
    key[63] = 1
    value[63] = 2

    await state.setBalance(addr, 9n)
    await state.putCode(addr, new Uint8Array([1, 2, 3]))
    await state.putStorage(addr, key, value)

    await state.checkpoint()
    await state.deleteAccount(addr)
    assert.isFalse(await state.accountExists(addr))
    assert.strictEqual((await state.getCode(addr)).length, 0)
    assert.isTrue(stateQrl.isEmptyQRLStorageValue(await state.getStorage(addr, key)))

    await state.revert()
    assert.isTrue(await state.accountExists(addr))
    assert.strictEqual(await state.getBalance(addr), 9n)
    assert.deepEqual([...(await state.getCode(addr))], [1, 2, 3])
    assert.strictEqual((await state.getStorage(addr, key))[63], 2)
  })

  it('commits code and storage changes over previous values', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(11)
    const key = new Uint8Array(64)
    const first = new Uint8Array(64)
    const second = new Uint8Array(64)
    key[63] = 1
    first[63] = 1
    second[63] = 2

    await state.putCode(addr, new Uint8Array([1]))
    await state.putStorage(addr, key, first)

    await state.checkpoint()
    await state.putCode(addr, new Uint8Array([2, 3]))
    await state.putStorage(addr, key, second)
    await state.commit()

    assert.deepEqual([...(await state.getCode(addr))], [2, 3])
    assert.strictEqual((await state.getStorage(addr, key))[63], 2)
  })

  it('keeps shallow copies isolated while a checkpoint is active', async () => {
    const state = new stateQrl.QRLStateManager()
    const addr = address(12)
    const key = new Uint8Array(64)
    const base = new Uint8Array(64)
    const changed = new Uint8Array(64)
    key[63] = 1
    base[63] = 1
    changed[63] = 2

    await state.putStorage(addr, key, base)
    await state.checkpoint()
    await state.putStorage(addr, key, changed)

    const copy = state.shallowCopy()
    await copy.revert()

    assert.strictEqual((await copy.getStorage(addr, key))[63], 1)
    assert.strictEqual((await state.getStorage(addr, key))[63], 2)
  })
})
