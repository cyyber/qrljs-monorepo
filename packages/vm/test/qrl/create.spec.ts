import { qrl as evmQrl } from '@theqrl/evm'
import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function createTx(data: Partial<txQrl.QRLDynamicFeeTxData> = {}): txQrl.QRLDynamicFeeTransaction {
  return new txQrl.QRLDynamicFeeTransaction({
    chainId: 1n,
    nonce: 0n,
    gasTipCap: 0n,
    gasFeeCap: 0n,
    gasLimit: 80000n,
    value: 0n,
    data: new Uint8Array([0x60, 0x00, 0x60, 0x00, 0x53, 0x60, 0x01, 0x60, 0x00, 0xf3]),
    ...data,
  })
}

async function assertRejects(action: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await action()
  } catch (error) {
    assert.strictEqual((error as qrl.QRLRunTxError).code, code)
    return
  }
  assert.fail('Expected promise to reject')
}

describe('runQRLTx contract creation', () => {
  it('derives address, stores runtime code, increments nonce, and transfers value', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)

    const expectedAddress = qrl.createQRLContractAddress(sender, 0n)
    const result = await qrl.runQRLTx({
      tx: createTx({ value: 9n }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.isTrue(result.createdAddress?.equals(expectedAddress))
    assert.deepEqual(await stateManager.getCode(expectedAddress), new Uint8Array([0]))
    assert.strictEqual(await stateManager.getNonce(sender), 1n)
    assert.strictEqual(await stateManager.getBalance(sender), 991n)
    assert.strictEqual(await stateManager.getBalance(expectedAddress), 9n)
  })

  it('warms the created address for its own init code as go-qrl does', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)

    // ADDRESS BALANCE POP STOP: go-qrl uses 53158 gas, the BALANCE of the
    // contract being created costing the warm 100.
    const result = await qrl.runQRLTx({
      tx: createTx({ data: new Uint8Array([0x30, 0x31, 0x50, 0x00]) }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.gasUsed, 53158n)
  })

  it('charges for storing the created code as go-qrl does', async () => {
    // PUSH2 512 PUSH1 0 RETURN: 512 zero bytes of runtime code.
    const data = new Uint8Array([0x61, 0x02, 0x00, 0x60, 0x00, 0xf3])
    const sender = address(1)
    const createdAddress = qrl.createQRLContractAddress(sender, 0n)

    // go-qrl uses 155504 gas, 102400 of it for the 512 bytes.
    const stored = new stateQrl.QRLStateManager()
    await stored.setBalance(sender, 1000n)
    const result = await qrl.runQRLTx({
      tx: createTx({ data, gasLimit: 1_000_000n }),
      stateManager: stored,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.gasUsed, 155504n)
    assert.strictEqual(await stored.getCodeSize(createdAddress), 512)

    // A gas limit of 60000 does not cover it: go-qrl fails the transaction
    // with all its gas used and nothing stored.
    const unpaid = new stateQrl.QRLStateManager()
    await unpaid.setBalance(sender, 1000n)
    const failed = await qrl.runQRLTx({
      tx: createTx({ data, gasLimit: 60_000n }),
      stateManager: unpaid,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(failed.status, 0)
    assert.strictEqual(failed.gasUsed, 60_000n)
    assert.strictEqual(await unpaid.getCodeSize(createdAddress), 0)
    assert.strictEqual(await unpaid.getNonce(sender), 1n)
  })

  it('starts the created contract at nonce 1 as go-qrl does', async () => {
    const sender = address(1)
    const createdAddress = qrl.createQRLContractAddress(sender, 0n)

    const stateManager = new stateQrl.QRLStateManager()
    await stateManager.setBalance(sender, 1000n)
    const result = await qrl.runQRLTx({
      tx: createTx(),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(await stateManager.getNonce(createdAddress), 1n)

    // A creation that fails leaves no account behind.
    const reverting = new stateQrl.QRLStateManager()
    await reverting.setBalance(sender, 1000n)
    const failed = await qrl.runQRLTx({
      tx: createTx({ data: new Uint8Array([0x60, 0x00, 0x60, 0x00, 0xfd]) }),
      stateManager: reverting,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(failed.status, 0)
    assert.strictEqual(await reverting.getNonce(createdAddress), 0n)
  })

  it('fails a creation onto an existing contract with all its gas as go-qrl does', async () => {
    const sender = address(1)
    const createdAddress = qrl.createQRLContractAddress(sender, 0n)

    // The address holds code in the one case and a nonce in the other. go-qrl
    // includes the transaction, failed, with its nonce and all its gas used.
    for (const occupy of [
      (stateManager: stateQrl.QRLStateManager) =>
        stateManager.putCode(createdAddress, new Uint8Array([0x00])),
      (stateManager: stateQrl.QRLStateManager) => stateManager.setNonce(createdAddress, 1n),
    ]) {
      const stateManager = new stateQrl.QRLStateManager()
      await stateManager.setBalance(sender, 1000n)
      await occupy(stateManager)
      const code = await stateManager.getCode(createdAddress)

      const result = await qrl.runQRLTx({
        tx: createTx({ gasLimit: 100_000n, value: 5n }),
        stateManager,
        sender,
        context: { chainId: 1n },
      })

      assert.strictEqual(result.status, 0)
      assert.strictEqual(result.gasUsed, 100_000n)
      assert.strictEqual(await stateManager.getNonce(sender), 1n)
      assert.strictEqual(await stateManager.getBalance(sender), 1000n)
      assert.deepEqual(await stateManager.getCode(createdAddress), code)
      assert.strictEqual(await stateManager.getBalance(createdAddress), 0n)
    }
  })

  it('does not store code when init execution reverts', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)
    const createdAddress = qrl.createQRLContractAddress(sender, 0n)

    const result = await qrl.runQRLTx({
      tx: createTx({ data: new Uint8Array([0x60, 0x00, 0x60, 0x00, 0xfd]) }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 0)
    assert.deepEqual(await stateManager.getCode(createdAddress), new Uint8Array())
    assert.strictEqual(await stateManager.getNonce(sender), 1n)
  })

  it('rejects top-level contract creation with invalid deployed code', async () => {
    const sender = address(1)
    const createdAddress = qrl.createQRLContractAddress(sender, 0n)

    // Code that starts with 0xef, and code of one byte over the size limit:
    // go-qrl fails either creation with all the gas of the transaction used.
    for (const [data, gasLimit] of [
      [[0x60, 0xef, 0x60, 0x00, 0x53, 0x60, 0x01, 0x60, 0x00, 0xf3], 100_000n],
      [[0x61, 0x60, 0x01, 0x60, 0x00, 0xf3], 6_000_000n],
    ] as const) {
      const stateManager = new stateQrl.QRLStateManager()
      await stateManager.setBalance(sender, 1000n)

      const result = await qrl.runQRLTx({
        tx: createTx({ data: new Uint8Array(data), gasLimit }),
        stateManager,
        sender,
        context: { chainId: 1n },
      })

      assert.strictEqual(result.status, 0)
      assert.strictEqual(result.gasUsed, gasLimit)
      assert.deepEqual(await stateManager.getCode(createdAddress), new Uint8Array())
      assert.strictEqual(await stateManager.getNonce(createdAddress), 0n)
      assert.strictEqual(await stateManager.getNonce(sender), 1n)
    }
  })

  it('rejects top-level contract creation when init code exceeds the QRL limit', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)
    const createdAddress = qrl.createQRLContractAddress(sender, 0n)

    await assertRejects(
      () =>
        qrl.runQRLTx({
          // With the gas for it: go-qrl looks at the intrinsic gas first.
          tx: createTx({
            data: new Uint8Array(evmQrl.QRL_MAX_INIT_CODE_SIZE + 1),
            gasLimit: 1000000n,
          }),
          stateManager,
          sender,
          context: { chainId: 1n },
        }),
      'INIT_CODE_SIZE_EXCEEDED',
    )

    assert.deepEqual(await stateManager.getCode(createdAddress), new Uint8Array())
    assert.strictEqual(await stateManager.getNonce(sender), 0n)
    assert.strictEqual(await stateManager.getBalance(sender), 1000n)
  })
})
