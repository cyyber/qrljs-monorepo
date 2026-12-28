import type { PrefixedHexString } from '@theqrl/util'
import { hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, expect, it } from 'vitest'
import { qrl as stateQrl } from '../../src/index.ts'

const ADDRESS = utilQrl.Address.fromBytes(new Uint8Array(64).fill(0x11)).toString()

async function assertRejects(action: () => Promise<unknown>): Promise<void> {
  try {
    await action()
  } catch {
    return
  }
  assert.fail('Expected promise to reject')
}

describe('QRL genesis loader', () => {
  it('loads prefunded accounts, code, nonce, and storage', async () => {
    const state = new stateQrl.StateManager()
    const address = utilQrl.Address.fromString(ADDRESS)
    const key: PrefixedHexString = `0x${'01'.repeat(64)}`
    const value: PrefixedHexString = `0x${'02'.repeat(64)}`

    await stateQrl.applyGenesisState(state, {
      [ADDRESS]: {
        balance: '100',
        nonce: 2,
        code: '0x010203',
        storage: {
          [key]: value,
        },
      },
    })

    assert.strictEqual(await state.getBalance(address), 100n)
    assert.strictEqual(await state.getNonce(address), 2n)
    assert.deepEqual([...(await state.getCode(address))], [1, 2, 3])
    assert.deepEqual(await state.getStorage(address, hexToBytes(key)), hexToBytes(value))
  })

  it('loads hex balances through constructor genesis options', async () => {
    const state = new stateQrl.StateManager({
      genesis: {
        [ADDRESS]: {
          balance: '0x10',
        },
      },
    })

    assert.strictEqual(await state.getBalance(utilQrl.Address.fromString(ADDRESS)), 16n)
  })

  it('accepts exactly 105 million quanta and rejects one extra planck before writing', async () => {
    const limit = 105_000_000n * 10n ** 18n
    const other = utilQrl.Address.zero().toString()
    const alloc = { [ADDRESS]: { balance: (limit - 1n).toString() }, [other]: { balance: '0x1' } }
    const state = new stateQrl.StateManager({ genesis: alloc })
    const root = await state.getStateRoot()
    const over = { [ADDRESS]: { balance: limit }, [other]: { balance: '0x1' } }
    assert.throws(() => new stateQrl.StateManager({ genesis: over }), /exceeds 105000000/)
    await expect(state.applyGenesisState(over)).rejects.toThrow(/exceeds 105000000/)
    await expect(state.applyGenesisState({ [other]: { balance: '2' } })).rejects.toThrow(
      /exceeds 105000000/,
    )
    assert.deepEqual(await state.getStateRoot(), root)
    await state.applyGenesisState({ [other]: { balance: '1' } })
    assert.deepEqual(await state.getStateRoot(), root)
  })

  it('counts only the last balance for each address and rejects negative offsets', async () => {
    const limit = 105_000_000n * 10n ** 18n
    const address = utilQrl.Address.fromBytes(new Uint8Array(64).fill(0xab))
    const state = new stateQrl.StateManager({
      genesis: {
        [address.toString().toUpperCase()]: { balance: limit },
        [address.toString()]: { balance: '0x02' },
      },
    })
    assert.strictEqual(await state.getBalance(address), 2n)
    const invalid = { [ADDRESS]: { balance: -1n }, [address.toString()]: { balance: limit + 1n } }
    await expect(state.applyGenesisState(invalid)).rejects.toThrow(/Invalid QRL account balance/)
    assert.strictEqual(await state.getBalance(address), 2n)
  })

  it('left-pads short JSON storage keys and values only at genesis', async () => {
    const short: PrefixedHexString = `0x${'00'.repeat(31)}22`
    const key: PrefixedHexString = `0x${'00'.repeat(63)}22`
    const value: PrefixedHexString = `0x${'00'.repeat(63)}ab`
    const state = new stateQrl.StateManager({
      genesis: { [ADDRESS]: { storage: { [short]: '0xab' } } },
    })
    const full = new stateQrl.StateManager({
      genesis: { [ADDRESS]: { storage: { [key]: value } } },
    })
    assert.deepEqual(await state.getStateRoot(), await full.getStateRoot())
    const address = utilQrl.Address.fromString(ADDRESS)
    assert.deepEqual(await state.getStorage(address, hexToBytes(key)), hexToBytes(value))
    await expect(state.getStorage(address, hexToBytes(short))).rejects.toThrow(/storage key length/)
  })

  it('rejects malformed or oversized storage before publishing any accounts', async () => {
    const state = new stateQrl.StateManager()
    const oversized = `0x${'11'.repeat(65)}`
    for (const word of ['0x1', '0xgg', oversized]) {
      for (const storage of [{ [word]: '0x01' }, { '0x01': word }]) {
        await assertRejects(() => state.applyGenesisState({ [ADDRESS]: { balance: 1n, storage } }))
        assert.isFalse(await state.accountExists(utilQrl.Address.fromString(ADDRESS)))
      }
    }
    await assertRejects(() => state.applyGenesisState({ notAQrlAddress: { balance: 1n } }))
  })
})
