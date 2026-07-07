import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

describe('QRL_CONSOLE_LOG_ADDRESS', () => {
  it('is a 64-byte address', () => {
    assert.strictEqual(qrl.QRL_CONSOLE_LOG_ADDRESS.bytes.length, 64)
    assert.strictEqual(qrl.QRL_CONSOLE_LOG_ADDRESS_HEX.length, 128)
  })

  it('spells the ASCII marker in the low bytes', () => {
    const marker = new TextEncoder().encode('qrl.console.log')
    const low = qrl.QRL_CONSOLE_LOG_ADDRESS.bytes.slice(64 - marker.length)

    assert.deepEqual(new Uint8Array(low), marker)
  })

  it('has zero high bytes', () => {
    const marker = new TextEncoder().encode('qrl.console.log')
    const high = qrl.QRL_CONSOLE_LOG_ADDRESS.bytes.slice(0, 64 - marker.length)

    assert.isTrue(high.every((byte) => byte === 0))
  })

  it('round-trips through string parsing', () => {
    const reparsed = qrl.QRLAddress.fromString(qrl.QRL_CONSOLE_LOG_ADDRESS.toString())

    assert.isTrue(reparsed.equals(qrl.QRL_CONSOLE_LOG_ADDRESS))
  })

  it('matches the hex constant', () => {
    assert.strictEqual(qrl.QRL_CONSOLE_LOG_ADDRESS.toHex(), `0x${qrl.QRL_CONSOLE_LOG_ADDRESS_HEX}`)
  })
})
