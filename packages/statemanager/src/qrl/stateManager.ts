import { keccak_512 } from '@noble/hashes/sha3.js'
import { MerklePatriciaTrie } from '@theqrl/mpt'
import { RLP } from '@theqrl/rlp'
import {
  QRLJSErrorWithoutCode,
  bigIntToUnpaddedBytes,
  bytesToHex,
  hexToBytes,
  qrl,
} from '@theqrl/util'

import { QRLAccount, normalizeBalance, normalizeNonce } from './account.ts'
import {
  assertQRLStorageKey,
  assertQRLStorageValue,
  emptyQRLStorageValue,
  isEmptyQRLStorageValue,
} from './storage.ts'

import type { PrefixedHexString } from '@theqrl/util'
import type { QRLGenesisState } from './genesis.ts'

interface QRLStateLayer {
  accounts: Map<string, QRLAccount | undefined>
  code: Map<string, Uint8Array>
  storage: Map<string, Map<string, Uint8Array>>
  /** The accounts that were touched while empty, to be dropped if they still are. */
  touched: Set<string>
}

/** How many states go-qrl keeps in memory to go back to, if it is not told to keep them all. */
export const QRL_STATE_ROOTS_KEPT = 128

export interface QRLStateManagerOptions {
  genesis?: QRLGenesisState
  /**
   * How many states are kept to go back to with setStateRoot: the ones a
   * state root was taken of last. As many as go-qrl keeps in memory, if not
   * given. Infinity keeps them all, and 0 none.
   */
  stateRootsKept?: number
}

export class QRLStateManager {
  private readonly stack: QRLStateLayer[] = [emptyLayer()]
  /** The states that are kept, by their root: the one a root was taken of longest ago first. */
  private readonly keptStates = new Map<string, QRLStateLayer>()
  private readonly stateRootsKept: number

  public constructor(options: QRLStateManagerOptions = {}) {
    this.stateRootsKept = options.stateRootsKept ?? QRL_STATE_ROOTS_KEPT
    if (options.genesis !== undefined) {
      this.applyGenesisStateSync(options.genesis)
    }
  }

  public async applyGenesisState(genesis: QRLGenesisState): Promise<void> {
    this.applyGenesisStateSync(genesis)
  }

  public async getAccount(address: qrl.QRLAddress): Promise<QRLAccount | undefined> {
    return this.getAccountSync(address)?.clone()
  }

  public async putAccount(address: qrl.QRLAddress, account: QRLAccount): Promise<void> {
    this.putAccountSync(address, account)
  }

  public async deleteAccount(address: qrl.QRLAddress): Promise<void> {
    const key = addressKey(address)
    this.topLayer().accounts.set(key, undefined)
    this.topLayer().code.delete(key)
    this.topLayer().storage.delete(key)
  }

  public async accountExists(address: qrl.QRLAddress): Promise<boolean> {
    return this.getAccountSync(address) !== undefined
  }

  public async getNonce(address: qrl.QRLAddress): Promise<bigint> {
    return this.getAccountSync(address)?.nonce ?? 0n
  }

  public async setNonce(address: qrl.QRLAddress, nonce: bigint | number): Promise<void> {
    const account = this.getOrCreateAccount(address)
    this.putAccountSync(address, account.with({ nonce: normalizeNonce(nonce) }))
  }

  public async incrementNonce(address: qrl.QRLAddress): Promise<void> {
    const nonce = await this.getNonce(address)
    await this.setNonce(address, nonce + 1n)
  }

  public async getBalance(address: qrl.QRLAddress): Promise<bigint> {
    return this.getAccountSync(address)?.balance ?? 0n
  }

  public async setBalance(address: qrl.QRLAddress, balance: bigint): Promise<void> {
    const account = this.getOrCreateAccount(address)
    this.putAccountSync(address, account.with({ balance: normalizeBalance(balance) }))
  }

  public async addBalance(address: qrl.QRLAddress, amount: bigint): Promise<void> {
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
  public async touchAccount(address: qrl.QRLAddress): Promise<void> {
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

  public async subBalance(address: qrl.QRLAddress, amount: bigint): Promise<void> {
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

  public async getCode(address: qrl.QRLAddress): Promise<Uint8Array> {
    return new Uint8Array(this.topLayer().code.get(addressKey(address)) ?? new Uint8Array(0))
  }

  public async putCode(address: qrl.QRLAddress, code: Uint8Array): Promise<void> {
    const key = addressKey(address)
    const codeCopy = new Uint8Array(code)
    this.topLayer().code.set(key, codeCopy)
    this.putAccountSync(
      address,
      this.getOrCreateAccount(address).with({ codeHash: keccak_512(codeCopy) }),
    )
  }

  public async getCodeSize(address: qrl.QRLAddress): Promise<number> {
    return (await this.getCode(address)).length
  }

  public async getStorage(address: qrl.QRLAddress, key: Uint8Array): Promise<Uint8Array> {
    assertQRLStorageKey(key)

    const accountStorage = this.topLayer().storage.get(addressKey(address))
    return new Uint8Array(accountStorage?.get(storageKey(key)) ?? emptyQRLStorageValue())
  }

  public async putStorage(
    address: qrl.QRLAddress,
    key: Uint8Array,
    value: Uint8Array,
  ): Promise<void> {
    assertQRLStorageKey(key)
    assertQRLStorageValue(value)

    const accountKey = addressKey(address)
    const top = this.topLayer()
    const accountStorage = top.storage.get(accountKey) ?? new Map<string, Uint8Array>()
    accountStorage.set(storageKey(key), new Uint8Array(value))
    top.storage.set(accountKey, accountStorage)

    if (this.getAccountSync(address) === undefined) {
      this.putAccountSync(address, QRLAccount.empty())
    }
  }

  public async clearStorage(address: qrl.QRLAddress): Promise<void> {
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

      const address = qrl.QRLAddress.fromHex(addressHex as PrefixedHexString)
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
  public async getAccountStorageRoot(address: qrl.QRLAddress): Promise<Uint8Array> {
    const trie = new MerklePatriciaTrie()
    const accountStorage = this.topLayer().storage.get(addressKey(address))
    if (accountStorage === undefined) {
      return trie.root()
    }

    for (const [key, value] of [...accountStorage.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      if (!isEmptyQRLStorageValue(value)) {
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

  public shallowCopy(): QRLStateManager {
    const copy = new QRLStateManager({ stateRootsKept: this.stateRootsKept })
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

  private keepState(root: Uint8Array, layer: QRLStateLayer): void {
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

  private getAccountSync(address: qrl.QRLAddress): QRLAccount | undefined {
    return this.topLayer().accounts.get(addressKey(address))
  }

  private putAccountSync(address: qrl.QRLAddress, account: QRLAccount): void {
    this.topLayer().accounts.set(addressKey(address), account.clone())
  }

  private getOrCreateAccount(address: qrl.QRLAddress): QRLAccount {
    return this.getAccountSync(address) ?? QRLAccount.empty()
  }

  private topLayer(): QRLStateLayer {
    return this.stack[this.stack.length - 1]
  }

  private applyGenesisStateSync(genesis: QRLGenesisState): void {
    for (const [addressInput, account] of Object.entries(genesis)) {
      const address = qrl.QRLAddress.fromString(addressInput)
      const balance = account.balance === undefined ? 0n : parseGenesisBigInt(account.balance)
      const nonce = account.nonce ?? 0n

      this.putAccountSync(address, new QRLAccount({ balance, nonce }))

      if (account.code !== undefined) {
        const code = parseGenesisBytes(account.code)
        this.topLayer().code.set(addressKey(address), code)
        this.putAccountSync(
          address,
          this.getOrCreateAccount(address).with({ codeHash: keccak_512(code) }),
        )
      }

      for (const [key, value] of Object.entries(account.storage ?? {})) {
        const storageKeyBytes = parseGenesisBytes(key)
        const storageValueBytes = parseGenesisBytes(value)
        assertQRLStorageKey(storageKeyBytes)
        assertQRLStorageValue(storageValueBytes)

        const accountStorage =
          this.topLayer().storage.get(addressKey(address)) ?? new Map<string, Uint8Array>()
        accountStorage.set(storageKey(storageKeyBytes), storageValueBytes)
        this.topLayer().storage.set(addressKey(address), accountStorage)
      }
    }
  }
}

function emptyLayer(): QRLStateLayer {
  return {
    accounts: new Map(),
    code: new Map(),
    storage: new Map(),
    touched: new Set(),
  }
}

function copyLayer(layer: QRLStateLayer): QRLStateLayer {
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

  const accounts = new Map<string, QRLAccount | undefined>()
  for (const [address, account] of layer.accounts) {
    accounts.set(address, account?.clone())
  }

  return { accounts, code, storage, touched: new Set(layer.touched) }
}

function addressKey(address: qrl.QRLAddress): string {
  return address.toHex()
}

function storageKey(key: Uint8Array): string {
  return bytesToHex(key)
}

function parseGenesisBigInt(value: bigint | string): bigint {
  if (typeof value === 'bigint') {
    return normalizeBalance(value)
  }
  if (/^0x[0-9a-fA-F]+$/.test(value)) {
    return normalizeBalance(BigInt(value))
  }
  if (/^[0-9]+$/.test(value)) {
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

function encodeStateAccount(account: QRLAccount): Uint8Array {
  return RLP.encode([
    bigIntToUnpaddedBytes(account.nonce),
    bigIntToUnpaddedBytes(account.balance),
    account.storageRoot,
    account.codeHash,
  ])
}
