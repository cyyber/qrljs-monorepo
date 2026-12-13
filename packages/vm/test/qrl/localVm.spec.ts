import { qrl as qrvmQrl } from '@theqrl/qrvm'
import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.Address {
  return utilQrl.Address.fromBytes(new Uint8Array(64).fill(byte))
}

describe('VM', () => {
  it('owns the execution primitives without creating a local chain', () => {
    const stateManager = new stateQrl.StateManager()
    const qrvm = new qrvmQrl.QRVM({ stateManager })
    const vm = new qrl.VM({ stateManager, qrvm })

    assert.strictEqual(vm.stateManager, stateManager)
    assert.strictEqual(vm.qrvm, qrvm)
    assert.isFalse('localChain' in vm)
  })

  it('executes transactions directly against its state manager', async () => {
    const vm = new qrl.VM({ context: { chainId: 1n } })
    const sender = address(1)
    const receiver = address(2)
    await vm.stateManager.setBalance(sender, 1000n)

    const result = await vm.runTx({
      tx: new txQrl.DynamicFeeTransaction({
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
