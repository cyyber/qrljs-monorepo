import { keccak_512 } from '@noble/hashes/sha3.js'
import { cryptoSignVerify } from '@theqrl/mldsa87'
import { bytesToHex, hexToBytes } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

// The seed 01 02 .. 30, and what go-qrl makes of it.
const SEED = Uint8Array.from({ length: 48 }, (_, i) => i + 1)
const EXTENDED_SEED = `0x010000${bytesToHex(SEED).slice(2)}` as const
const ADDRESS = `0x${'82f78b319474280f1a3c9937c6160d0842588f4707a32594ca396ef7000b5f24'}${'864a7d72e74054643f1447f6165e4d49c6a54b6bd7fdf3e907f4182e3b4447c3'}`
const PUBLIC_KEY_HASH = `0x${'c6915f1c52e64a200181e5aba86e6c9abece6bc01d9e30637c897c6ef2bea7ec'}${'edcf96c148131359753141e3e88c277869a2bdc83f176cda313a95316424dffd'}`
// A digest, and the hash of the deterministic signature go-qrl makes of it.
const DIGEST = hexToBytes(
  `0x${'046e49f42e0f2a5b621b108361965e10b6c5e24b309c9761b748aca8c10e8ad4'}${'073ae41f28704bc2ab2cb8f5d5d3c996555ac437ca924c0bfc96fb9914c496fa'}`,
)
const SIGNATURE_HASH = `0x${'7d502e0cc3ffe4180dfcbdaa5fb964be4b5116c10e2924fe403fb2ea62a3a8ee'}${'566d536967a821d56b62ec16fc33e42f5b1171056b59ee2cc2a47e4393dce856'}`

function code(action: () => unknown): string {
  try {
    action()
  } catch (error) {
    assert.instanceOf(error, qrl.QRLSigningError)
    return (error as qrl.QRLSigningError).code
  }
  return assert.fail('Expected to be refused')
}

describe('QRLMLDSA87Wallet', () => {
  it('makes the keys and the address go-qrl makes of a seed', () => {
    const wallet = qrl.QRLMLDSA87Wallet.fromSeed(SEED)

    assert.deepEqual(wallet.descriptor, new Uint8Array([1, 0, 0]))
    assert.strictEqual(wallet.publicKey.length, qrl.QRL_MLDSA87_PUBLIC_KEY_BYTES)
    assert.strictEqual(bytesToHex(keccak_512(wallet.publicKey)), PUBLIC_KEY_HASH)
    assert.strictEqual(bytesToHex(wallet.getAddress().toBytes()), ADDRESS)
    assert.strictEqual(bytesToHex(wallet.getExtendedSeed()), EXTENDED_SEED)

    // The extended seed is the descriptor and the seed: it gives the wallet again.
    const again = qrl.QRLMLDSA87Wallet.fromExtendedSeed(hexToBytes(EXTENDED_SEED))
    assert.deepEqual(again.publicKey, wallet.publicKey)
    // The address is that of the public key and the descriptor.
    assert.strictEqual(
      bytesToHex(qrl.qrlAddressFromPublicKey(wallet.publicKey, wallet.descriptor).toBytes()),
      ADDRESS,
    )

    // The seed is copied: the wallet is not that of what the seed is changed to.
    const seed = new Uint8Array(SEED)
    const kept = qrl.QRLMLDSA87Wallet.fromSeed(seed)
    seed.fill(0)
    assert.strictEqual(bytesToHex(kept.getExtendedSeed()), EXTENDED_SEED)
    const other = qrl.QRLMLDSA87Wallet.fromSeed(seed)
    assert.notDeepEqual(other.publicKey, wallet.publicKey)
    assert.notStrictEqual(bytesToHex(other.getAddress().toBytes()), ADDRESS)
  })

  it('signs a digest as go-qrl does', () => {
    const wallet = qrl.QRLMLDSA87Wallet.fromSeed(SEED)
    const context = qrl.qrlSigningContext(wallet.descriptor)
    // "ZOND", the version 1, and the descriptor.
    assert.strictEqual(bytesToHex(context), '0x5a4f4e4401010000')

    // The deterministic signature is the one go-qrl makes, byte for byte.
    const deterministic = wallet.sign(DIGEST, { deterministic: true })
    assert.strictEqual(deterministic.length, qrl.QRL_MLDSA87_SIGNATURE_BYTES)
    assert.strictEqual(bytesToHex(keccak_512(deterministic)), SIGNATURE_HASH)
    assert.deepEqual(wallet.sign(DIGEST, { deterministic: true }), deterministic)

    // As go-qrl, the wallet does not sign a digest twice with one signature.
    const first = wallet.sign(DIGEST)
    const second = wallet.sign(DIGEST)
    assert.notDeepEqual(first, second)
    assert.notDeepEqual(first, deterministic)
    for (const signature of [deterministic, first, second]) {
      assert.isTrue(cryptoSignVerify(signature, DIGEST, wallet.publicKey, context))
    }
    // A signature is one of its context, and of its digest.
    assert.isFalse(cryptoSignVerify(first, DIGEST, wallet.publicKey, new Uint8Array(0)))
    assert.isFalse(cryptoSignVerify(first, new Uint8Array(64), wallet.publicKey, context))
  })

  it('refuses the seeds, digests, keys and descriptors go-qrl refuses', () => {
    assert.strictEqual(
      code(() => qrl.QRLMLDSA87Wallet.fromSeed(SEED.subarray(1))),
      'INVALID_SEED',
    )
    assert.strictEqual(
      code(() => qrl.QRLMLDSA87Wallet.fromSeed(new Uint8Array(49))),
      'INVALID_SEED',
    )
    const extended = hexToBytes(EXTENDED_SEED)
    assert.strictEqual(
      code(() => qrl.QRLMLDSA87Wallet.fromExtendedSeed(extended.subarray(1))),
      'INVALID_SEED',
    )
    // A wallet of another type, and a descriptor with more than a type.
    for (const descriptor of [
      [0, 0, 0],
      [2, 0, 0],
      [1, 1, 0],
      [1, 0, 1],
    ]) {
      const changed = new Uint8Array(extended)
      changed.set(descriptor)
      assert.strictEqual(
        code(() => qrl.QRLMLDSA87Wallet.fromExtendedSeed(changed)),
        'INVALID_DESCRIPTOR',
      )
      assert.isFalse(qrl.isValidQRLDescriptor(new Uint8Array(descriptor)))
    }
    assert.isFalse(qrl.isValidQRLDescriptor(new Uint8Array([1, 0])))

    const wallet = qrl.QRLMLDSA87Wallet.fromSeed(SEED)
    assert.strictEqual(
      code(() => wallet.sign(DIGEST.subarray(1))),
      'INVALID_DIGEST',
    )
    assert.strictEqual(
      code(() => wallet.sign(new Uint8Array(65))),
      'INVALID_DIGEST',
    )

    // An address is of a descriptor of ML-DSA-87 and a key of its length
    // that is not weak. Under a weak key, such as the one of zeros, anyone
    // can make a signature that verifies.
    const { publicKey, descriptor } = wallet
    assert.strictEqual(
      code(() => qrl.qrlAddressFromPublicKey(publicKey, new Uint8Array(3))),
      'INVALID_DESCRIPTOR',
    )
    assert.strictEqual(
      code(() => qrl.qrlAddressFromPublicKey(publicKey, new Uint8Array([1, 0, 1]))),
      'INVALID_DESCRIPTOR',
    )
    assert.strictEqual(
      code(() => qrl.qrlAddressFromPublicKey(publicKey.subarray(1), descriptor)),
      'INVALID_PUBLIC_KEY_SIZE',
    )
    assert.strictEqual(
      code(() => qrl.qrlAddressFromPublicKey(new Uint8Array(2592), descriptor)),
      'WEAK_PUBLIC_KEY',
    )
    assert.strictEqual(
      code(() => qrl.qrlAddressFromPublicKey(new Uint8Array(2592).fill(0xff, 32), descriptor)),
      'WEAK_PUBLIC_KEY',
    )
    assert.strictEqual(
      code(() => qrl.qrlAddressFromPublicKey(new Uint8Array(2592), new Uint8Array(3))),
      'INVALID_DESCRIPTOR',
    )
  })

  it('has no keys after they are overwritten', () => {
    const wallet = qrl.QRLMLDSA87Wallet.fromSeed(SEED)
    wallet.zeroize()

    assert.strictEqual(
      code(() => wallet.sign(DIGEST)),
      'WALLET_ZEROIZED',
    )
    assert.strictEqual(
      code(() => wallet.getExtendedSeed()),
      'WALLET_ZEROIZED',
    )
    // The public key and the address are no secret, and stay.
    assert.strictEqual(bytesToHex(wallet.getAddress().toBytes()), ADDRESS)
  })
})
