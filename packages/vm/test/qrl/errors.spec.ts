import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

describe('RunTxError', () => {
  it('exposes a stable code and message', () => {
    const error = qrl.runTxError('TEST_CODE', 'test message')

    assert.instanceOf(error, qrl.RunTxError)
    assert.strictEqual(error.name, 'RunTxError')
    assert.strictEqual(error.code, 'TEST_CODE')
    assert.strictEqual(error.message, 'test message')
  })
})
