import { qrl as evmQrl } from '@theqrl/evm'
import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

describe('QRL low-level VM API', () => {
  it('composes execution, tracing, receipts, roots, and state copies', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const tracedOpcodes: number[] = []
    const evm = new evmQrl.QRLEVM({
      stateManager,
      traceListener: {
        step: (step) => tracedOpcodes.push(step.opcode),
      },
    })
    const vm = new qrl.QRLVM({
      stateManager,
      evm,
      context: { chainId: 1n },
    })
    const sender = address(1)
    const receiver = address(2)

    await stateManager.setBalance(sender, 1000n)
    await stateManager.putCode(receiver, new Uint8Array([0x00]))

    const result = await vm.runTx({
      tx: new txQrl.QRLDynamicFeeTransaction({
        chainId: 1n,
        nonce: 0n,
        gasTipCap: 0n,
        gasFeeCap: 0n,
        gasLimit: 50000n,
        to: receiver,
        value: 10n,
      }),
      sender,
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(await stateManager.getBalance(sender), 990n)
    assert.strictEqual(await stateManager.getBalance(receiver), 10n)
    assert.include(tracedOpcodes, 0x00)

    const receipt = qrl.createQRLReceiptFromRunTxResult({
      result,
      blockHash: new Uint8Array(64).fill(3),
      blockNumber: 4n,
      transactionIndex: 5,
    })

    assert.strictEqual(receipt.status, 1)
    assert.strictEqual(receipt.blockNumber, 4n)
    assert.strictEqual(receipt.transactionIndex, 5)

    const stateRoot = await stateManager.getStateRoot()
    const stateCopy = stateManager.shallowCopy()
    assert.deepEqual(await stateCopy.getStateRoot(), stateRoot)

    await stateCopy.setBalance(receiver, 99n)
    assert.strictEqual(await stateManager.getBalance(receiver), 10n)
    assert.strictEqual(await stateCopy.getBalance(receiver), 99n)
  })

  it('simulates a state-changing call by reverting an outer checkpoint', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const target = address(3)
    const storageKey = new Uint8Array(64)
    const evm = new evmQrl.QRLEVM({ stateManager })

    // PUSH1 0x2a; PUSH0; SSTORE; STOP
    await stateManager.putCode(target, new Uint8Array([0x60, 0x2a, 0x5f, 0x55, 0x00]))
    const stateRootBeforeCall = await stateManager.getStateRoot()

    await stateManager.checkpoint()
    const result = await evm.runCall({
      to: target,
      caller: address(4),
      gasLimit: 100000n,
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual((await stateManager.getStorage(target, storageKey))[63], 0x2a)

    await stateManager.revert()
    assert.isTrue((await stateManager.getStorage(target, storageKey)).every((byte) => byte === 0))
    assert.deepEqual(await stateManager.getStateRoot(), stateRootBeforeCall)
  })
})
