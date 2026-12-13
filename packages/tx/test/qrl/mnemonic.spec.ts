import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

// cspell:ignore cahot qrlqrl abac abackaback

// The seed 01 02 .. 30, and what go-qrllib makes of it.
const SEED = Uint8Array.from({ length: 48 }, (_, i) => i + 1)
const ADDRESS = `0x${'82f78b319474280f1a3c9937c6160d0842588f4707a32594ca396ef7000b5f24'}${'864a7d72e74054643f1447f6165e4d49c6a54b6bd7fdf3e907f4182e3b4447c3'}`
const MNEMONIC = [
  'absorb aback absorb burial age final alpha loaf april rarity athens tend',
  'badly banana bay drum betray invade blush people brain spider buggy active',
  'cahot crag cash growth chef myopic clean senate collar victor',
].join(' ')

function code(action: () => unknown): string {
  try {
    action()
  } catch (error) {
    assert.instanceOf(error, qrl.QRLSigningError)
    return (error as qrl.QRLSigningError).code
  }
  return assert.fail('Expected to be refused')
}

describe('QRL mnemonic', () => {
  it('has the word list of go-qrllib', () => {
    const words = qrl.QRL_MNEMONIC_WORD_LIST
    // A word for each value of 12 bits.
    assert.strictEqual(words.length, 4096)
    assert.strictEqual(new Set(words).size, 4096)
    assert.strictEqual(words[0], 'aback')
    assert.strictEqual(words[4095], 'zurich')
    // From go-qrllib: the SHA-256 hash of its words, a new line between two.
    assert.strictEqual(
      bytesToHex(sha256(new TextEncoder().encode(words.join('\n')))),
      '0x64f7103e5a263fc5b84667204712cee34657c655ae4c35f5ba08fc17b9603d5f',
    )
    assert.isTrue(Object.isFrozen(words))
  })

  it('writes bytes as the words go-qrllib writes them as', () => {
    const written = (hex: `0x${string}`): string => qrl.qrlBytesToMnemonic(hexToBytes(hex))

    assert.strictEqual(written('0x'), '')
    assert.strictEqual(written('0x000000'), 'aback aback')
    assert.strictEqual(written('0xffffff'), 'zurich zurich')
    assert.strictEqual(written('0x012345'), 'accent crush')
    assert.strictEqual(written('0x0123456789ab'), 'accent crush heaven open')

    // Two words hold 3 bytes: bytes that are no multiple of 3 are refused.
    for (const hex of ['0x01', '0x0102', '0x01020304'] as const) {
      assert.strictEqual(
        code(() => written(hex)),
        'INVALID_MNEMONIC',
      )
    }
  })

  it('reads words as go-qrllib reads them', () => {
    const read = (mnemonic: string): string => bytesToHex(qrl.qrlMnemonicToBytes(mnemonic))

    assert.strictEqual(read('aback aback'), '0x000000')
    assert.strictEqual(read('zurich zurich'), '0xffffff')
    assert.strictEqual(read('accent crush'), '0x012345')
    assert.strictEqual(read('accent crush heaven open'), '0x0123456789ab')
    assert.strictEqual(read('aback aback aback aback'), '0x000000000000')

    // What go-qrllib refuses: words that are not an even number, a word that
    // is not in the list as it is written there, and anything but one space
    // between two words.
    for (const mnemonic of [
      '',
      ' ',
      'aback',
      'aback aback aback',
      'aback  aback',
      'aback   aback',
      ' aback aback',
      'aback aback ',
      ' aback aback ',
      'aback aback\n',
      'Aback aback',
      'ABACK ABACK',
      'aback qrlqrl',
      'aback abac',
      'aback\taback',
      'aback\naback',
      'aback,aback',
      'abackaback aback',
    ]) {
      assert.strictEqual(
        code(() => read(mnemonic)),
        'INVALID_MNEMONIC',
        JSON.stringify(mnemonic),
      )
    }
    assert.strictEqual(
      code(() => qrl.qrlMnemonicToBytes(['aback', 'aback'] as unknown as string)),
      'INVALID_MNEMONIC',
    )

    // The bytes of the words of bytes are those bytes.
    for (let length = 0; length <= 60; length += 3) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 73 + length * 31 + 5) & 0xff)
      const mnemonic = qrl.qrlBytesToMnemonic(bytes)
      assert.strictEqual(mnemonic === '' ? 0 : mnemonic.split(' ').length, (length / 3) * 2)
      if (length > 0) {
        assert.deepEqual(qrl.qrlMnemonicToBytes(mnemonic), bytes)
      }
    }
  })

  it('gives the mnemonic of a wallet, and the wallet of a mnemonic, as go-qrllib does', () => {
    const wallet = qrl.QRLMLDSA87Wallet.fromSeed(SEED)
    assert.strictEqual(wallet.getMnemonic(), MNEMONIC)
    assert.strictEqual(MNEMONIC.split(' ').length, 34)

    const restored = qrl.QRLMLDSA87Wallet.fromMnemonic(MNEMONIC)
    assert.strictEqual(bytesToHex(restored.getAddress().toBytes()), ADDRESS)
    assert.deepEqual(restored.publicKey, wallet.publicKey)
    assert.deepEqual(restored.getExtendedSeed(), wallet.getExtendedSeed())
    assert.strictEqual(restored.getMnemonic(), MNEMONIC)

    // A wallet that is generated is the wallet of its mnemonic.
    const generated = qrl.QRLMLDSA87Wallet.generate()
    const words = generated.getMnemonic()
    assert.strictEqual(words.split(' ').length, 34)
    assert.isTrue(
      qrl.QRLMLDSA87Wallet.fromMnemonic(words).getAddress().equals(generated.getAddress()),
    )
    // And it signs a transaction as that wallet.
    const tx = new qrl.QRLDynamicFeeTransaction({
      chainId: 1n,
      nonce: 0n,
      gasTipCap: 1n,
      gasFeeCap: 2n,
      gasLimit: 21000n,
    })
    const signed = tx.sign(qrl.QRLMLDSA87Wallet.fromMnemonic(words))
    assert.isTrue(qrl.createQRLTxSigner(1n).sender(signed).equals(generated.getAddress()))

    // What go-qrllib refuses: what is no mnemonic, words that are not those
    // of an extended seed, and a descriptor that is not one of ML-DSA-87.
    const restore = (mnemonic: string): string =>
      code(() => qrl.QRLMLDSA87Wallet.fromMnemonic(mnemonic))
    const listed = MNEMONIC.split(' ')
    assert.strictEqual(restore(listed.slice(0, 33).join(' ')), 'INVALID_MNEMONIC')
    assert.strictEqual(restore(MNEMONIC.toUpperCase()), 'INVALID_MNEMONIC')
    assert.strictEqual(restore(`${MNEMONIC} `), 'INVALID_MNEMONIC')
    assert.strictEqual(restore(listed.join('  ')), 'INVALID_MNEMONIC')
    assert.strictEqual(restore(''), 'INVALID_MNEMONIC')
    assert.strictEqual(restore(listed.slice(0, 32).join(' ')), 'INVALID_SEED')
    assert.strictEqual(restore(`${MNEMONIC} aback aback`), 'INVALID_SEED')
    assert.strictEqual(restore(qrl.qrlBytesToMnemonic(SEED)), 'INVALID_SEED')
    const ofAnother = qrl.qrlBytesToMnemonic(new Uint8Array([2, 0, 0, ...SEED]))
    assert.isTrue(ofAnother.startsWith('action aback '))
    assert.strictEqual(restore(ofAnother), 'INVALID_DESCRIPTOR')
    assert.strictEqual(
      restore(qrl.qrlBytesToMnemonic(new Uint8Array([1, 0, 1, ...SEED]))),
      'INVALID_DESCRIPTOR',
    )

    // A wallet without its keys has no mnemonic.
    restored.zeroize()
    assert.strictEqual(
      code(() => restored.getMnemonic()),
      'WALLET_ZEROIZED',
    )
  })
})
