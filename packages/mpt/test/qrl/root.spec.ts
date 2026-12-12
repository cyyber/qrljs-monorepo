import { bytesToHex, hexToBytes } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { MerklePatriciaTrie } from '../../src/index.ts'

import type { PrefixedHexString } from '@theqrl/util'

const utf8ToBytes = (value: string): Uint8Array => new TextEncoder().encode(value)

describe('QRL Merkle Patricia Trie', () => {
  it('returns the canonical empty trie root', () => {
    const trie = new MerklePatriciaTrie()

    assert.strictEqual(
      bytesToHex(trie.root()),
      `0x${'a088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc6'}${'29084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e'}`,
    )
  })

  it('matches go-qrl for a single leaf', async () => {
    const trie = new MerklePatriciaTrie()
    await trie.put(utf8ToBytes('key'), utf8ToBytes('value'))

    assert.strictEqual(
      bytesToHex(trie.root()),
      `0x${'474c33f9e7f5120fa491ab14cf0b1e8b78ed59629e51eb9a11a6fe8cc188f00b'}${'97bc89349d69e5ee66c32773308b95c880ec2f70290353096014b5c3ffaaa58f'}`,
    )
  })

  it('matches go-qrl for sorted branch entries independent of insertion order', async () => {
    const trie = new MerklePatriciaTrie()
    await trie.put(utf8ToBytes('receipt:2'), utf8ToBytes('second'))
    await trie.put(utf8ToBytes('receipt:1'), utf8ToBytes('first'))

    assert.strictEqual(
      bytesToHex(trie.root()),
      `0x${'70c5287acf45d4cd9a062168fff68263527b70698d4383be3e8f6a1371f51b73'}${'738d343b037d32d2c0c1523bc00256f1224a212d95913d64705aea5a1f95814a'}`,
    )
  })

  it('copies inserted values before storing them', async () => {
    const trie = new MerklePatriciaTrie()
    const value = utf8ToBytes('mutable')

    await trie.put(utf8ToBytes('key'), value)
    const beforeMutation = bytesToHex(trie.root())
    value.fill(0)

    assert.strictEqual(bytesToHex(trie.root()), beforeMutation)
  })

  it('overwrites existing keys and matches go-qrl', async () => {
    const trie = new MerklePatriciaTrie()
    const key = hexToBytes('0x01' as PrefixedHexString)

    await trie.put(key, utf8ToBytes('first'))
    const firstRoot = bytesToHex(trie.root())
    await trie.put(key, utf8ToBytes('second'))

    assert.notStrictEqual(bytesToHex(trie.root()), firstRoot)
    assert.strictEqual(
      bytesToHex(trie.root()),
      `0x${'ba5f84af782802e47c2aa485a826f2d701e225ef0b4388dd2745b778986a8d95'}${'5be9883dbd05ff8867e538582aeeb38b4953bf8e53f4152f00f3b5e9e01ca34a'}`,
    )
  })

  it('matches go-qrl for mixed branch, extension, and leaf nodes', async () => {
    const trie = new MerklePatriciaTrie()
    await trie.put(utf8ToBytes('do'), utf8ToBytes('verb'))
    await trie.put(utf8ToBytes('dog'), utf8ToBytes('puppy'))
    await trie.put(utf8ToBytes('doge'), utf8ToBytes('coin'))
    await trie.put(utf8ToBytes('horse'), utf8ToBytes('stallion'))

    assert.strictEqual(
      bytesToHex(trie.root()),
      `0x${'fb5c11b9b15072fff5faa78c6266fd0b5f7fc3b60e096c3780469a09bd557dda'}${'0abd660837840a9d973e3394d9909f20814be368bc7350e1f30806b31992adec'}`,
    )
  })

  it('matches go-qrl on either side of the 64-byte embedding threshold', async () => {
    // A node that encodes to fewer than 64 bytes is embedded in its parent, a
    // longer one is referenced by its hash.
    const rootOf = async (firstLength: number, secondLength: number) => {
      const trie = new MerklePatriciaTrie()
      await trie.put(new Uint8Array([0x10]), utf8ToBytes('a'.repeat(firstLength)))
      await trie.put(new Uint8Array([0x20]), utf8ToBytes('b'.repeat(secondLength)))
      return bytesToHex(trie.root())
    }

    // Leaves of 44 encoded bytes: embedded here, hashed under a 32-byte threshold.
    assert.strictEqual(
      await rootOf(40, 40),
      `0x${'d9a53a130ed5e729cee39cfc39d436822ae94c0cd8e20fd5285363fbb9421f14'}${'319cd74d7b25abd3138435912e9051fcef9b1072d14435561125d5b2013032f3'}`,
    )
    // Leaves of 63 and 64 encoded bytes: only the first is embedded.
    assert.strictEqual(
      await rootOf(59, 60),
      `0x${'3090df67efb1f7b4e00a846de9c7702212425a20f7463f84b4b75455b1fde905'}${'05452063b8086e56090abd5a9a0b248f4e2edea9d8f0acd9a536324a64eeb7fb'}`,
    )
    // Leaves of 74 encoded bytes: both hashed.
    assert.strictEqual(
      await rootOf(70, 70),
      `0x${'91486e43addcc3c3b4753edc8f5236c70bca5821631f3723e8aa42f1375bba11'}${'26cb53fd8e03730b5603b7697d68776d0c8b740a6b7b680ccc2ce177a7c07cba'}`,
    )
  })

  it('returns root copies and does not change root for identical overwrites', async () => {
    const trie = new MerklePatriciaTrie()
    await trie.put(utf8ToBytes('key'), utf8ToBytes('value'))
    const firstRoot = trie.root()
    const expectedRoot = bytesToHex(firstRoot)

    firstRoot.fill(0)
    await trie.put(utf8ToBytes('key'), utf8ToBytes('value'))

    assert.strictEqual(bytesToHex(trie.root()), expectedRoot)
  })

  it('supports empty byte keys as branch values', async () => {
    const trie = new MerklePatriciaTrie()
    await trie.put(new Uint8Array(), utf8ToBytes('root-value'))
    await trie.put(new Uint8Array([0]), utf8ToBytes('child-value'))

    assert.strictEqual(
      bytesToHex(trie.root()),
      `0x${'7341c5e8f8362fd96bb7c8fb9c67456e57b3175d8ce8256d0666510f62ba3d97'}${'683dc0aec9f594ca39aa271d80ca93e8ac054c51eed0c3d35d7f2e2a557a627d'}`,
    )
  })
})
