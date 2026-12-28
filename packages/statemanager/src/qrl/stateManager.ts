import { keccak_512 } from '@noble/hashes/sha3.js'
import { MerklePatriciaTrie } from '@theqrl/mpt'
import { RLP } from '@theqrl/rlp'
import type { PrefixedHexString } from '@theqrl/util'
import {
  bigIntToUnpaddedBytes,
  bytesToHex,
  hexToBytes,
  QRLJSErrorWithoutCode,
  qrl,
} from '@theqrl/util'
import { Account, normalizeBalance, normalizeNonce } from './account.ts'
import { STORAGE_KEY_BYTES, STORAGE_VALUE_BYTES } from './constants.ts'
import type { GenesisAccount, GenesisState } from './genesis.ts'
import {
  assertStorageKey,
  assertStorageValue,
  emptyStorageValue,
  isEmptyStorageValue,
} from './storage.ts'

interface StateLayer {
  accounts: Map<string, Account | undefined>
  code: Map<string, Uint8Array>
  storage: Map<string, Map<string, Uint8Array>>
  /** The accounts that were touched while empty, to be dropped if they still are. */
  touched: Set<string>
}

/** How many states go-qrl keeps in memory to go back to, if it is not told to keep them all. */
export const STATE_ROOTS_KEPT = 128

export interface StateManagerOptions {
  genesis?: GenesisState
  /**
   * How many states are kept to go back to with setStateRoot: the ones a
   * state root was taken of last. As many as go-qrl keeps in memory, if not
   * given. Infinity keeps them all, and 0 none.
   */
  stateRootsKept?: number
}

export class StateManager {
  private readonly stack: StateLayer[] = [emptyLayer()]
  /** The states that are kept, by their root: the one a root was taken of longest ago first. */
  private readonly keptStates = new Map<string, StateLayer>()
  private readonly stateRootsKept: number

  public constructor(options: StateManagerOptions = {}) {
    this.stateRootsKept = options.stateRootsKept ?? STATE_ROOTS_KEPT
    if (options.genesis !== undefined) {
      this.applyGenesisStateSync(options.genesis)
    }
  }

  public async applyGenesisState(genesis: GenesisState): Promise<void> {
    this.applyGenesisStateSync(genesis)
  }

  public async getAccount(address: qrl.Address): Promise<Account | undefined> {
    return this.getAccountSync(address)?.clone()
  }

  public async putAccount(address: qrl.Address, account: Account): Promise<void> {
    this.putAccountSync(address, account)
  }

  public async deleteAccount(address: qrl.Address): Promise<void> {
    const key = addressKey(address)
    this.topLayer().accounts.set(key, undefined)
    this.topLayer().code.delete(key)
    this.topLayer().storage.delete(key)
  }

  public async accountExists(address: qrl.Address): Promise<boolean> {
    return this.getAccountSync(address) !== undefined
  }

  public async getNonce(address: qrl.Address): Promise<bigint> {
    return this.getAccountSync(address)?.nonce ?? 0n
  }

  public async setNonce(address: qrl.Address, nonce: bigint | number): Promise<void> {
    const account = this.getOrCreateAccount(address)
    this.putAccountSync(address, account.with({ nonce: normalizeNonce(nonce) }))
  }

  public async incrementNonce(address: qrl.Address): Promise<void> {
    const nonce = await this.getNonce(address)
    await this.setNonce(address, nonce + 1n)
  }

  public async getBalance(address: qrl.Address): Promise<bigint> {
    return this.getAccountSync(address)?.balance ?? 0n
  }

  public async setBalance(address: qrl.Address, balance: bigint): Promise<void> {
    const account = this.getOrCreateAccount(address)
    this.putAccountSync(address, account.with({ balance: normalizeBalance(balance) }))
  }

  public async addBalance(address: qrl.Address, amount: bigint): Promise<void> {
    const balance = normalizeBalance(amount)
    if (balance === 0n) {
      // As in go-qrl, an account that is given nothing is touched and no more.
      await this.touchAccount(address)
      return
    }
    await this.setBalance(address, (await this.getBalance(address)) + balance)
  }

  /**
   * go-qrl keeps no empty account that a transaction has touched: one without
   * nonce, balance and code, which only the genesis can have put in the state.
   * The touch is noted here, and undone if it is reverted.
   * cleanupTouchedAccounts drops the account, if it is still empty then.
   */
  public async touchAccount(address: qrl.Address): Promise<void> {
    if (this.getAccountSync(address)?.isEmpty() === true) {
      this.topLayer().touched.add(addressKey(address))
    }
  }

  /**
   * Drops the accounts that were touched and are empty, with their storage,
   * as go-qrl does when a transaction ends and before it takes a state root.
   */
  public async cleanupTouchedAccounts(): Promise<void> {
    const layer = this.topLayer()
    for (const key of layer.touched) {
      if (layer.accounts.get(key)?.isEmpty() === true) {
        layer.accounts.set(key, undefined)
        layer.code.delete(key)
        layer.storage.delete(key)
      }
    }
    layer.touched.clear()
  }

  public async subBalance(address: qrl.Address, amount: bigint): Promise<void> {
    const balance = normalizeBalance(amount)
    if (balance === 0n) {
      return
    }
    const current = await this.getBalance(address)
    if (balance > current) {
      throw QRLJSErrorWithoutCode('QRL account balance underflow')
    }
    await this.setBalance(address, current - balance)
  }

  public async getCode(address: qrl.Address): Promise<Uint8Array> {
    return new Uint8Array(this.topLayer().code.get(addressKey(address)) ?? new Uint8Array(0))
  }

  public async putCode(address: qrl.Address, code: Uint8Array): Promise<void> {
    const key = addressKey(address)
    const codeCopy = new Uint8Array(code)
    this.topLayer().code.set(key, codeCopy)
    this.putAccountSync(
      address,
      this.getOrCreateAccount(address).with({ codeHash: keccak_512(codeCopy) }),
    )
  }

  public async getCodeSize(address: qrl.Address): Promise<number> {
    return (await this.getCode(address)).length
  }

  public async getStorage(address: qrl.Address, key: Uint8Array): Promise<Uint8Array> {
    assertStorageKey(key)

    const accountStorage = this.topLayer().storage.get(addressKey(address))
    return new Uint8Array(accountStorage?.get(storageKey(key)) ?? emptyStorageValue())
  }

  public async putStorage(address: qrl.Address, key: Uint8Array, value: Uint8Array): Promise<void> {
    assertStorageKey(key)
    assertStorageValue(value)

    const accountKey = addressKey(address)
    const top = this.topLayer()
    const accountStorage = top.storage.get(accountKey) ?? new Map<string, Uint8Array>()
    accountStorage.set(storageKey(key), new Uint8Array(value))
    top.storage.set(accountKey, accountStorage)

    if (this.getAccountSync(address) === undefined) {
      this.putAccountSync(address, Account.empty())
    }
  }

  public async clearStorage(address: qrl.Address): Promise<void> {
    this.topLayer().storage.delete(addressKey(address))
  }

  /**
   * The root of the account trie as go-qrl derives it: an account is stored under the
   * Keccak-512 hash of its address.
   */
  public async getStateRoot(): Promise<Uint8Array> {
    // go-qrl takes no root of a state with touched empty accounts in it.
    await this.cleanupTouchedAccounts()

    const trie = new MerklePatriciaTrie()
    const layer = this.topLayer()

    for (const [addressHex, account] of [...layer.accounts.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      if (account === undefined) {
        continue
      }

      const address = qrl.Address.fromHex(addressHex as PrefixedHexString)
      const storageRoot = await this.getAccountStorageRoot(address)
      const stateAccount = account.with({ storageRoot })
      await trie.put(keccak_512(address.toBytes()), encodeStateAccount(stateAccount))
    }

    const root = trie.root()
    this.keepState(root, layer)
    return root
  }

  /** Whether the state with a root is kept, to go back to. */
  public async hasStateRoot(root: Uint8Array): Promise<boolean> {
    return this.keptStates.has(bytesToHex(root))
  }

  /**
   * Goes back to the state with a root: one a state root was taken of, and
   * that is still kept. As go-qrl runs a block on the state of its parent,
   * which is not always the state it has run last.
   */
  public async setStateRoot(root: Uint8Array): Promise<void> {
    if (this.stack.length > 1) {
      throw QRLJSErrorWithoutCode('Cannot set the QRL state root with an active checkpoint')
    }
    const state = this.keptStates.get(bytesToHex(root))
    if (state === undefined) {
      throw QRLJSErrorWithoutCode(
        `QRL state manager does not have the state of root ${bytesToHex(root)}`,
      )
    }
    this.stack[0] = copyLayer(state)
  }

  /**
   * The root of an account's storage trie as go-qrl derives it: a value is stored without
   * its leading zero bytes, RLP encoded, under the Keccak-512 hash of its slot.
   */
  public async getAccountStorageRoot(address: qrl.Address): Promise<Uint8Array> {
    const trie = new MerklePatriciaTrie()
    const accountStorage = this.topLayer().storage.get(addressKey(address))
    if (accountStorage === undefined) {
      return trie.root()
    }

    for (const [key, value] of [...accountStorage.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      if (!isEmptyStorageValue(value)) {
        await trie.put(
          keccak_512(hexToBytes(key as PrefixedHexString)),
          RLP.encode(stripLeadingZeros(value)),
        )
      }
    }

    return trie.root()
  }

  public async checkpoint(): Promise<void> {
    this.stack.push(copyLayer(this.topLayer()))
  }

  public async commit(): Promise<void> {
    if (this.stack.length <= 1) {
      throw QRLJSErrorWithoutCode('Cannot commit without an active QRL state checkpoint')
    }
    this.stack.splice(-2, 1)
  }

  public async revert(): Promise<void> {
    if (this.stack.length <= 1) {
      throw QRLJSErrorWithoutCode('Cannot revert without an active QRL state checkpoint')
    }
    this.stack.pop()
  }

  public shallowCopy(): StateManager {
    const copy = new StateManager({ stateRootsKept: this.stateRootsKept })
    copy.stack.length = 0
    for (const layer of this.stack) {
      copy.stack.push(copyLayer(layer))
    }
    // A kept state is not changed, so the copy can have the same ones.
    for (const [root, state] of this.keptStates) {
      copy.keptStates.set(root, state)
    }
    return copy
  }

  private keepState(root: Uint8Array, layer: StateLayer): void {
    if (this.stateRootsKept <= 0) {
      return
    }
    const key = bytesToHex(root)
    const state = this.keptStates.get(key) ?? copyLayer(layer)
    // The state a root was taken of last is the one dropped last.
    this.keptStates.delete(key)
    this.keptStates.set(key, state)
    for (const oldest of this.keptStates.keys()) {
      if (this.keptStates.size <= this.stateRootsKept) {
        break
      }
      this.keptStates.delete(oldest)
    }
  }

  private getAccountSync(address: qrl.Address): Account | undefined {
    return this.topLayer().accounts.get(addressKey(address))
  }

  private putAccountSync(address: qrl.Address, account: Account): void {
    this.topLayer().accounts.set(addressKey(address), account.clone())
  }

  private getOrCreateAccount(address: qrl.Address): Account {
    return this.getAccountSync(address) ?? Account.empty()
  }

  private topLayer(): StateLayer {
    return this.stack[this.stack.length - 1]
  }

  private applyGenesisStateSync(genesis: GenesisState): void {
    // Stage the import so a rejected balance, nonce or storage slot cannot
    // leave a partially initialized state behind.
    const layer = copyLayer(this.topLayer())
    for (const [key, account] of genesisAccounts(genesis, layer.accounts)) {
      const code = account.code === undefined ? undefined : parseGenesisBytes(account.code)
      const storage = new Map<string, Uint8Array>()
      for (const [slot, value] of Object.entries(account.storage ?? {})) {
        const slotBytes = parseGenesisStorage(slot, STORAGE_KEY_BYTES)
        storage.set(storageKey(slotBytes), parseGenesisStorage(value, STORAGE_VALUE_BYTES))
      }
      layer.accounts.set(
        key,
        new Account({
          balance: account.balance,
          nonce: account.nonce,
          codeHash: code === undefined ? undefined : keccak_512(code),
        }),
      )
      if (code === undefined) layer.code.delete(key)
      else layer.code.set(key, code)
      if (storage.size === 0) layer.storage.delete(key)
      else layer.storage.set(key, storage)
    }
    this.stack[this.stack.length - 1] = layer
  }
}

function emptyLayer(): StateLayer {
  return {
    accounts: new Map(),
    code: new Map(),
    storage: new Map(),
    touched: new Set(),
  }
}

function copyLayer(layer: StateLayer): StateLayer {
  const storage = new Map<string, Map<string, Uint8Array>>()
  for (const [address, accountStorage] of layer.storage) {
    const storageCopy = new Map<string, Uint8Array>()
    for (const [key, value] of accountStorage) {
      storageCopy.set(key, new Uint8Array(value))
    }
    storage.set(address, storageCopy)
  }

  const code = new Map<string, Uint8Array>()
  for (const [address, value] of layer.code) {
    code.set(address, new Uint8Array(value))
  }

  const accounts = new Map<string, Account | undefined>()
  for (const [address, account] of layer.accounts) {
    accounts.set(address, account?.clone())
  }

  return { accounts, code, storage, touched: new Set(layer.touched) }
}

function addressKey(address: qrl.Address): string {
  return address.toHex()
}

function storageKey(key: Uint8Array): string {
  return bytesToHex(key)
}

const MAX_GENESIS_PLANCK = 105_000_000n * 10n ** 18n

/** Check an execution allocation even when its state root is already known. */
export function validateGenesisSupply(genesis: GenesisState): void {
  genesisAccounts(genesis)
}

function genesisAccounts(
  genesis: GenesisState,
  existing?: ReadonlyMap<string, Account | undefined>,
) {
  // As in go-qrl's address-keyed allocation, count only the final entry for
  // each address, including when two spellings differ only in case.
  const accounts = new Map<string, GenesisAccount & { balance: bigint }>()
  for (const [input, account] of Object.entries(genesis)) {
    const key = addressKey(qrl.Address.fromString(input))
    const balance = account.balance === undefined ? 0n : parseGenesisBigInt(account.balance)
    accounts.set(key, { ...account, balance })
  }

  let total = 0n
  if (existing !== undefined) {
    for (const [key, account] of existing) {
      if (account !== undefined && !accounts.has(key)) total += account.balance
    }
  }
  for (const account of accounts.values()) total += account.balance
  if (total > MAX_GENESIS_PLANCK) {
    throw QRLJSErrorWithoutCode('genesis allocation exceeds 105000000 quanta')
  }
  return accounts
}

// Genesis JSON permits shorter hex words. Runtime storage remains exactly 64 bytes.
function parseGenesisStorage(value: Uint8Array | string, width: number): Uint8Array {
  if (value instanceof Uint8Array) {
    if (value.length !== width) throw QRLJSErrorWithoutCode('Invalid QRL genesis storage length')
    return new Uint8Array(value)
  }
  const hex = value.startsWith('0x') ? value.slice(2) : value
  if (hex.length > width * 2 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw QRLJSErrorWithoutCode(`Invalid QRL genesis storage word=${value}`)
  }
  return hexToBytes(`0x${hex.padStart(width * 2, '0')}`)
}

function parseGenesisBigInt(value: bigint | string): bigint {
  if (typeof value === 'bigint') {
    return normalizeBalance(value)
  }
  if (typeof value === 'string' && /^0x[0-9a-fA-F]+$/.test(value)) {
    return normalizeBalance(BigInt(value))
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    return normalizeBalance(BigInt(value))
  }
  throw QRLJSErrorWithoutCode(`Invalid QRL genesis bigint=${value}`)
}

function parseGenesisBytes(value: Uint8Array | string): Uint8Array {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value)
  }
  if (!/^0x[0-9a-fA-F]*$/.test(value)) {
    throw QRLJSErrorWithoutCode(`Invalid QRL genesis hex bytes=${value}`)
  }
  return hexToBytes(value as PrefixedHexString)
}

function stripLeadingZeros(bytes: Uint8Array): Uint8Array {
  let start = 0
  while (start < bytes.length && bytes[start] === 0) {
    start++
  }
  return bytes.subarray(start)
}

function encodeStateAccount(account: Account): Uint8Array {
  return RLP.encode([
    bigIntToUnpaddedBytes(account.nonce),
    bigIntToUnpaddedBytes(account.balance),
    account.storageRoot,
    account.codeHash,
  ])
}
