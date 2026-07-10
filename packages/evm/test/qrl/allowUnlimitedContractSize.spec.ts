import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

const OVERSIZED = 24_577 // one byte above QRL_MAX_CODE_SIZE

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

// Init code returning `size` zeroed bytes as the deployed code:
// PUSH3 size, PUSH0, RETURN.
function oversizedInitCode(size: number): number[] {
  return [
    0x62,
    Math.floor(size / 65536) % 256,
    Math.floor(size / 256) % 256,
    size % 256,
    0x5f,
    0xf3,
  ]
}

// Outer runtime: CODECOPY the trailing init code into memory, CREATE, STOP.
// Leaves the created address (or 0 on failure) on the stack.
function nestedCreateCode(initCode: number[]): number[] {
  const prefix = [
    0x60,
    initCode.length,
    0x60,
    0x00, // patched below to the code offset of the trailing init code
    0x5f,
    0x39,
    0x60,
    initCode.length,
    0x5f,
    0x5f,
    0xf0,
  ]
  const after = [0x00]
  prefix[3] = prefix.length + after.length
  return [...prefix, ...after, ...initCode]
}

describe('QRL allowUnlimitedContractSize', () => {
  it('fails a nested CREATE of oversized code by default', async () => {
    const evm = new qrl.QRLEVM({ stateManager: new stateQrl.QRLStateManager() })

    const result = await evm.runCode({
      to: address(1),
      code: new Uint8Array(nestedCreateCode(oversizedInitCode(OVERSIZED))),
      gasLimit: 100_000_000n,
    })

    assert.isUndefined(result.exceptionError)
    // CREATE pushes 0 when the deployment fails.
    assert.strictEqual(result.stack?.pop().toBigInt(), 0n)
  })

  it('deploys oversized code through a nested CREATE when enabled', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const evm = new qrl.QRLEVM({
      stateManager,
      allowUnlimitedContractSize: true,
    })

    const result = await evm.runCode({
      to: address(1),
      code: new Uint8Array(nestedCreateCode(oversizedInitCode(OVERSIZED))),
      gasLimit: 100_000_000n,
    })

    assert.isUndefined(result.exceptionError)
    const created = result.stack?.pop().toBigInt()
    assert.notStrictEqual(created, 0n)
  })
})
