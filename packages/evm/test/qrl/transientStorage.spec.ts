import { qrl as stateQrl } from '@theqrl/statemanager'
import { hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

// The value of go-qrl's TestOpTstore (core/vm/instructions_test.go): a full
// 64-byte VM word, so both halves of the value are covered.
const VALUE = hexToBytes(
  `0x${
    'abcdef00000000000000abba000000000deaf000000c0de00100000000133700' +
    '00deadbeef00000000000000000000000000000000000000000000000000cafe'
  }`,
)

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

// PUSH1 0x40 PUSH0 PUSH0 PUSH0 [PUSH0] PUSH64 target PUSH3 0x010000 <opcode>:
// a call that passes no input and writes the output word to memory offset 0.
function callCode(opcode: 0xf1 | 0xf4 | 0xfa, target: utilQrl.QRLAddress): number[] {
  return [
    0x60,
    0x40,
    0x5f,
    0x5f,
    0x5f,
    ...(opcode === 0xf1 ? [0x5f] : []),
    0x9f,
    ...target.toBytes(),
    0x62,
    0x01,
    0x00,
    0x00,
    opcode,
  ]
}

// PUSH0 TLOAD PUSH0 MSTORE PUSH1 0x40 PUSH0 RETURN
const RETURN_SLOT_ZERO = [0x5f, 0x5c, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3]
// PUSH1 value PUSH0 TSTORE
const storeSlotZero = (value: number) => [0x60, value, 0x5f, 0x5d]
// PUSH0 PUSH0 REVERT
const REVERT = [0x5f, 0x5f, 0xfd]

describe('QRL transient storage', () => {
  it('reads back a full 64-byte word at warm-read gas', async () => {
    const evm = new qrl.QRLEVM()
    // PUSH64 value PUSH0 TSTORE, then return slot 0.
    const code = Uint8Array.from([0x9f, ...VALUE, 0x5f, 0x5d, ...RETURN_SLOT_ZERO])
    const result = await evm.runCode({ code })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.returnValue, VALUE)
    // PUSH64 PUSH0 TSTORE PUSH0 TLOAD PUSH0 MSTORE PUSH1 PUSH0 RETURN, with one
    // word of new memory.
    assert.strictEqual(result.gasUsed, 3n + 2n + 100n + 2n + 100n + 2n + 3n + 3n + 3n + 2n)
  })

  it('reads zero from a slot that was never written', async () => {
    const evm = new qrl.QRLEVM()
    const result = await evm.runCode({ code: Uint8Array.from(RETURN_SLOT_ZERO) })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.returnValue, new Uint8Array(64))
  })

  it('keys slots by all 512 bits', async () => {
    const evm = new qrl.QRLEVM()
    // Slot 2^256 + 1 and slot 1 differ only above the low 32 bytes.
    const highKey = new Uint8Array(33)
    highKey[0] = 1
    highKey[32] = 1
    const result = await evm.runCode({
      code: Uint8Array.from([
        // PUSH1 0x2a PUSH33 highKey TSTORE
        0x60,
        0x2a,
        0x80,
        ...highKey,
        0x5d,
        // PUSH1 1 TLOAD PUSH0 MSTORE
        0x60,
        0x01,
        0x5c,
        0x5f,
        0x52,
        // PUSH33 highKey TLOAD PUSH1 0x40 MSTORE
        0x80,
        ...highKey,
        0x5c,
        0x60,
        0x40,
        0x52,
        // PUSH1 0x80 PUSH0 RETURN
        0x60,
        0x80,
        0x5f,
        0xf3,
      ]),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.returnValue[63], 0)
    assert.strictEqual(result.returnValue[127], 0x2a)
  })

  it('rejects TSTORE in a static call and leaves the value untouched', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const contract = address(1)
    // With call data: PUSH1 2 PUSH0 TSTORE. Without: PUSH1 1 PUSH0 TSTORE, a
    // static call to itself with one byte of call data, then return the
    // call's success flag and slot 0.
    const writeTwo = [...storeSlotZero(2), 0x00]
    const staticSelfCall = [
      // PUSH0 PUSH0 PUSH1 1 PUSH0 PUSH64 contract PUSH3 0x010000 STATICCALL
      0x5f,
      0x5f,
      0x60,
      0x01,
      0x5f,
      0x9f,
      ...contract.toBytes(),
      0x62,
      0x01,
      0x00,
      0x00,
      0xfa,
    ]
    const main = [
      ...storeSlotZero(1),
      ...staticSelfCall,
      // PUSH0 MSTORE PUSH0 TLOAD PUSH1 0x40 MSTORE PUSH1 0x80 PUSH0 RETURN
      0x5f,
      0x52,
      0x5f,
      0x5c,
      0x60,
      0x40,
      0x52,
      0x60,
      0x80,
      0x5f,
      0xf3,
    ]
    // CALLDATASIZE PUSH1 dest JUMPI <main> JUMPDEST <writeTwo>
    const dest = 4 + main.length
    const code = Uint8Array.from([0x36, 0x60, dest, 0x57, ...main, 0x5b, ...writeTwo])
    await stateManager.putCode(contract, code)
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCall({ to: contract })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.returnValue[63], 0, 'the static call must fail')
    assert.strictEqual(result.returnValue[127], 1)
  })

  it('keeps a slot per contract, shared with delegate calls', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(1)
    const reader = address(2)
    await stateManager.putCode(reader, Uint8Array.from(RETURN_SLOT_ZERO))
    const evm = new qrl.QRLEVM({ stateManager })
    const slotZeroSeenBy = async (opcode: 0xf1 | 0xf4) => {
      const result = await evm.runCode({
        to: caller,
        code: Uint8Array.from([
          ...storeSlotZero(7),
          ...callCode(opcode, reader),
          // PUSH1 0x40 PUSH0 RETURN
          0x60,
          0x40,
          0x5f,
          0xf3,
        ]),
      })
      assert.isUndefined(result.exceptionError)
      return result.returnValue[63]
    }

    assert.strictEqual(await slotZeroSeenBy(0xf1), 0)
    assert.strictEqual(await slotZeroSeenBy(0xf4), 7)
  })

  it('undoes the writes of a reverted call and keeps those of a successful one', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(1)
    const writer = address(2)
    const failingWriter = address(3)
    const nestedFailingWriter = address(4)
    await stateManager.putCode(writer, Uint8Array.from([...storeSlotZero(2), 0x00]))
    await stateManager.putCode(failingWriter, Uint8Array.from([...storeSlotZero(3), ...REVERT]))
    // Its delegate call to `writer` succeeds, then the frame reverts.
    await stateManager.putCode(
      nestedFailingWriter,
      Uint8Array.from([...callCode(0xf4, writer), ...REVERT]),
    )
    const evm = new qrl.QRLEVM({ stateManager })
    // Each target runs as a delegate call, so it writes the caller's slot 0.
    const slotZeroAfter = async (target: utilQrl.QRLAddress) => {
      const result = await evm.runCode({
        to: caller,
        code: Uint8Array.from([
          ...storeSlotZero(1),
          ...callCode(0xf4, target),
          ...RETURN_SLOT_ZERO,
        ]),
      })
      assert.isUndefined(result.exceptionError)
      return result.returnValue[63]
    }

    assert.strictEqual(await slotZeroAfter(writer), 2)
    assert.strictEqual(await slotZeroAfter(failingWriter), 1)
    assert.strictEqual(await slotZeroAfter(nestedFailingWriter), 1)
  })

  it('starts every transaction empty', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const contract = address(1)
    const evm = new qrl.QRLEVM({ stateManager })

    const write = await evm.runCode({
      to: contract,
      code: Uint8Array.from([...storeSlotZero(9), ...RETURN_SLOT_ZERO]),
    })
    const read = await evm.runCode({ to: contract, code: Uint8Array.from(RETURN_SLOT_ZERO) })

    assert.strictEqual(write.returnValue[63], 9)
    assert.strictEqual(read.returnValue[63], 0)
  })

  it('journals writes so a snapshot can be restored', () => {
    const storage = new qrl.QRLTransientStorage()
    const key = new Uint8Array(64)
    const one = new Uint8Array(64).fill(1)
    const two = new Uint8Array(64).fill(2)

    storage.put(address(1), key, one)
    const snapshot = storage.snapshot()
    storage.put(address(1), key, two)
    storage.put(address(2), key, two)
    storage.revertTo(snapshot)

    assert.deepEqual(storage.get(address(1), key), one)
    assert.deepEqual(storage.get(address(2), key), new Uint8Array(64))
    assert.throws(() => storage.get(address(1), new Uint8Array(32)), qrl.QRLVMError)
  })
})
