import { qrl as evmQrl } from '@theqrl/evm'
import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

describe('QRLVM', () => {
  it('owns the execution primitives without creating a local chain', () => {
    const stateManager = new stateQrl.QRLStateManager()
    const evm = new evmQrl.QRLEVM({ stateManager })
    const vm = new qrl.QRLVM({ stateManager, evm })

    assert.strictEqual(vm.stateManager, stateManager)
    assert.strictEqual(vm.evm, evm)
    assert.isFalse('localChain' in vm)
  })

  it('executes transactions directly against its state manager', async () => {
    const vm = new qrl.QRLVM({ context: { chainId: 1n } })
    const sender = address(1)
    const receiver = address(2)
    await vm.stateManager.setBalance(sender, 1000n)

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
    assert.strictEqual(await vm.stateManager.getNonce(sender), 1n)
    assert.strictEqual(await vm.stateManager.getBalance(sender), 990n)
    assert.strictEqual(await vm.stateManager.getBalance(receiver), 10n)
  })
})
