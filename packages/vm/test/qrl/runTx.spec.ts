import { qrl as qrvmQrl } from '@theqrl/qrvm'
import { qrl as stateQrl } from '@theqrl/statemanager'
import { qrl as txQrl } from '@theqrl/tx'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.Address {
  return utilQrl.Address.fromBytes(new Uint8Array(64).fill(byte))
}

function tx(data: Partial<txQrl.DynamicFeeTxData> = {}): txQrl.DynamicFeeTransaction {
  return new txQrl.DynamicFeeTransaction({
    chainId: 1n,
    nonce: 0n,
    gasTipCap: 0n,
    gasFeeCap: 0n,
    gasLimit: 50000n,
    to: address(2),
    value: 0n,
    ...data,
  })
}

async function assertRejects(action: () => Promise<unknown>, code?: string): Promise<void> {
  try {
    await action()
  } catch (error) {
    if (code !== undefined) {
      assert.strictEqual((error as qrl.RunTxError).code, code)
    }
    return
  }
  assert.fail('Expected promise to reject')
}

describe('runTx', () => {
  it('rejects an unsigned transaction, wrong chain id, bad nonce, and insufficient funds', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)

    // A transaction that is not signed has no sender, unless it is given one.
    await assertRejects(
      () => qrl.runTx({ tx: tx(), stateManager, context: { chainId: 1n } }),
      'INVALID_SENDER',
    )
    await assertRejects(
      () => qrl.runTx({ tx: tx(), stateManager, sender, context: { chainId: 2n } }),
      'WRONG_CHAIN_ID',
    )
    await assertRejects(
      () => qrl.runTx({ tx: tx({ nonce: 1n }), stateManager, sender, context: { chainId: 1n } }),
      'NONCE_TOO_HIGH',
    )

    await stateManager.setNonce(sender, 1n)
    await assertRejects(
      () => qrl.runTx({ tx: tx({ nonce: 0n }), stateManager, sender, context: { chainId: 1n } }),
      'NONCE_TOO_LOW',
    )

    await stateManager.setNonce(sender, 0n)
    await assertRejects(
      () =>
        qrl.runTx({
          tx: tx({ gasFeeCap: 2n, value: 10n }),
          stateManager,
          sender,
          context: { chainId: 1n },
        }),
      'INSUFFICIENT_FUNDS',
    )
  })

  it('derives the sender of a transaction from its signature as go-qrl does', async () => {
    const wallet = txQrl.MLDSA87Wallet.fromSeed(Uint8Array.from({ length: 48 }, (_, i) => i + 1))
    const signer = txQrl.createZondSigner(1n)
    const from = wallet.getAddress()
    const funded = async (): Promise<stateQrl.StateManager> => {
      const stateManager = new stateQrl.StateManager()
      await stateManager.setBalance(from, 1_000_000n)
      return stateManager
    }
    const refusal = async (action: () => Promise<unknown>): Promise<qrl.RunTxError> => {
      try {
        await action()
      } catch (error) {
        assert.instanceOf(error, qrl.RunTxError)
        return error as qrl.RunTxError
      }
      return assert.fail('Expected the transaction to be refused')
    }
    const context = { chainId: 1n }
    const signed = txQrl.signTx(tx({ gasFeeCap: 1n, value: 5n }), signer, wallet)

    // Neither a sender nor a signer is given: the sender is the wallet.
    const stateManager = await funded()
    const result = await qrl.runTx({ tx: signed, stateManager, context })
    assert.strictEqual(result.gasUsed, 21000n)
    assert.strictEqual(await stateManager.getNonce(from), 1n)
    // No base fee and no tip: the gas costs nothing.
    assert.strictEqual(await stateManager.getBalance(from), 1_000_000n - 5n)
    assert.strictEqual(await stateManager.getBalance(address(2)), 5n)

    // A transaction that was changed after it was signed has no sender, and
    // one of another wallet has not the funds of this one.
    const changed = new txQrl.DynamicFeeTransaction({ ...signed, value: 6n })
    const unsigned = await refusal(async () =>
      qrl.runTx({ tx: changed, stateManager: await funded(), context }),
    )
    assert.strictEqual(unsigned.code, 'INVALID_SENDER')
    assert.strictEqual((unsigned.cause as txQrl.SigningError).code, 'INVALID_SIGNATURE')
    const other = txQrl.signTx(
      tx({ gasFeeCap: 1n }),
      signer,
      txQrl.MLDSA87Wallet.fromSeed(new Uint8Array(48)),
    )
    const poor = await refusal(async () =>
      qrl.runTx({ tx: other, stateManager: await funded(), context }),
    )
    assert.strictEqual(poor.code, 'INSUFFICIENT_FUNDS')

    // The chain of a transaction is checked before its signature, as in go-qrl.
    const ofTwo = txQrl.signTx(tx({ chainId: 2n }), txQrl.createZondSigner(2n), wallet)
    const otherChain = await refusal(async () =>
      qrl.runTx({ tx: ofTwo, stateManager: await funded(), context }),
    )
    assert.strictEqual(otherChain.code, 'WRONG_CHAIN_ID')
    const unsignedOfTwo = await refusal(async () =>
      qrl.runTx({ tx: tx({ chainId: 2n }), stateManager: await funded(), context }),
    )
    assert.strictEqual(unsignedOfTwo.code, 'WRONG_CHAIN_ID')

    // A sender that is given is the sender: the signature is not looked at.
    const given = await funded()
    await given.setBalance(address(7), 1_000_000n)
    await qrl.runTx({ tx: changed, stateManager: given, context, sender: address(7) })
    assert.strictEqual(await given.getNonce(address(7)), 1n)
    assert.strictEqual(await given.getNonce(from), 0n)

    // A signer that is given derives the sender in place of that of go-qrl.
    const own = await funded()
    await own.setBalance(address(8), 1_000_000n)
    const toEight: txQrl.Signer = {
      chainId: 1n,
      hash: (transaction, descriptor, extraParams) =>
        signer.hash(transaction, descriptor, extraParams),
      verify: () => true,
      sender: () => address(8),
    }
    await qrl.runTx({ tx: signed, stateManager: own, context, signer: toEight })
    assert.strictEqual(await own.getNonce(address(8)), 1n)
    const failing: txQrl.Signer = {
      ...toEight,
      sender: () => {
        throw new Error('no')
      },
    }
    const refused = await refusal(() =>
      qrl.runTx({ tx: signed, stateManager: own, context, signer: failing }),
    )
    assert.strictEqual(refused.code, 'INVALID_SENDER')
    assert.strictEqual((refused.cause as Error).message, 'no')
  })

  it('refuses a transaction with the error go-qrl gives first', async () => {
    // From go-qrl: a transaction that breaks several rules is refused for its
    // nonce, then for the code of its sender, then for its fees, then for the
    // funds of its sender, then for its intrinsic gas, and last for the size
    // of its init code.
    const stateManager = new stateQrl.StateManager()
    const contract = address(1)
    const poor = address(3)
    const rich = address(4)
    for (const account of [contract, poor, rich]) {
      await stateManager.setNonce(account, 5n)
      await stateManager.setBalance(account, account === rich ? 10n ** 18n : 1000n)
    }
    await stateManager.putCode(contract, new Uint8Array([0]))

    const refusal = async (
      sender: utilQrl.Address,
      data: Partial<txQrl.DynamicFeeTxData>,
    ): Promise<string> => {
      // A creation with too much init code and too little gas, a fee cap
      // below the tip and the base fee, and a nonce that is behind.
      const everything = {
        nonce: 4n,
        gasTipCap: 5n,
        gasFeeCap: 3n,
        gasLimit: 20000n,
        to: undefined,
        value: 2000n,
        data: new Uint8Array(qrvmQrl.MAX_INIT_CODE_SIZE + 1),
      }
      try {
        await qrl.runTx({
          tx: tx({ ...everything, ...data }),
          stateManager,
          sender,
          context: { chainId: 1n, baseFee: 7n, noBaseFee: false },
        })
      } catch (error) {
        return (error as qrl.RunTxError).code
      }
      return 'ran'
    }

    assert.strictEqual(await refusal(contract, {}), 'NONCE_TOO_LOW')
    assert.strictEqual(await refusal(contract, { nonce: 6n }), 'NONCE_TOO_HIGH')
    assert.strictEqual(await refusal(contract, { nonce: 5n }), 'SENDER_NOT_EOA')
    // An account at the last nonce there is has none to go to.
    const lastNonce = 2n ** 64n - 1n
    await stateManager.setNonce(contract, lastNonce)
    assert.strictEqual(await refusal(contract, { nonce: lastNonce }), 'NONCE_MAX')
    assert.strictEqual(await refusal(contract, { nonce: 4n }), 'NONCE_TOO_LOW')
    await stateManager.setNonce(contract, 5n)
    // Of the fees it is a fee cap and then a tip of more than 256 bits first.
    const bits256 = 2n ** 256n - 1n
    assert.strictEqual(
      await refusal(poor, { nonce: 5n, gasFeeCap: bits256 + 1n, gasTipCap: bits256 + 2n }),
      'FEE_CAP_VERY_HIGH',
    )
    assert.strictEqual(
      await refusal(poor, { nonce: 5n, gasFeeCap: bits256, gasTipCap: bits256 + 1n }),
      'TIP_VERY_HIGH',
    )
    assert.strictEqual(
      await refusal(poor, { nonce: 5n, gasFeeCap: bits256, gasTipCap: bits256 }),
      'INSUFFICIENT_FUNDS',
    )
    assert.strictEqual(await refusal(poor, { nonce: 5n }), 'FEE_CAP_BELOW_TIP')
    assert.strictEqual(await refusal(poor, { nonce: 5n, gasTipCap: 0n }), 'FEE_CAP_BELOW_BASE_FEE')
    const fees = { nonce: 5n, gasTipCap: 2n, gasFeeCap: 100n }
    assert.strictEqual(await refusal(poor, fees), 'INSUFFICIENT_FUNDS')
    assert.strictEqual(await refusal(rich, fees), 'INTRINSIC_GAS_TOO_LOW')
    assert.strictEqual(
      await refusal(rich, { ...fees, gasLimit: 1000000n }),
      'INIT_CODE_SIZE_EXCEEDED',
    )
    for (const account of [contract, poor, rich]) {
      assert.strictEqual(await stateManager.getNonce(account), 5n)
      assert.strictEqual(
        await stateManager.getBalance(account),
        account === rich ? 10n ** 18n : 1000n,
      )
    }
  })

  it('takes an account past its last nonce as go-qrl does when the nonce is not checked', async () => {
    // From go-qrl, for a message whose account checks are skipped: a call
    // starts the account over at nonce 0, and a creation fails with all of
    // its gas left but the intrinsic gas, the nonce staying where it is.
    const lastNonce = 2n ** 64n - 1n
    const sender = address(1)
    const context = { chainId: 1n, baseFee: 7n, noBaseFee: false }
    const fees = { nonce: lastNonce, gasTipCap: 2n, gasFeeCap: 100n, gasLimit: 1000000n }

    const called = new stateQrl.StateManager()
    await called.setNonce(sender, lastNonce)
    await called.setBalance(sender, 10n ** 18n)
    const call = await qrl.runTx({
      tx: tx({ ...fees, value: 2000n }),
      stateManager: called,
      sender,
      skipNonce: true,
      context,
    })
    assert.strictEqual(call.status, 1)
    assert.strictEqual(call.gasUsed, 21000n)
    assert.strictEqual(await called.getNonce(sender), 0n)
    assert.strictEqual(await called.getBalance(sender), 10n ** 18n - 21000n * 9n - 2000n)

    const created = new stateQrl.StateManager()
    await created.setNonce(sender, lastNonce)
    await created.setBalance(sender, 10n ** 18n)
    const creation = await qrl.runTx({
      tx: tx({ ...fees, to: undefined, value: 2000n, data: new Uint8Array(4) }),
      stateManager: created,
      sender,
      skipNonce: true,
      context,
    })
    assert.strictEqual(creation.status, 0)
    assert.strictEqual(creation.gasUsed, 53018n)
    assert.strictEqual(await created.getNonce(sender), lastNonce)
    assert.strictEqual(await created.getBalance(sender), 10n ** 18n - 53018n * 9n)
  })

  it('drops an empty account that a transaction touches as go-qrl does', async () => {
    // go-qrl keeps no empty account that a transaction touched: one without
    // nonce, balance and code, as a genesis can put in a state. A transfer of
    // nothing touches the account it is made to, and a fee of nothing the
    // coinbase.
    const sender = address(1)
    const empty = address(2)
    const failing = address(3)
    const emptyIsLeftBy = async (
      data: Partial<txQrl.DynamicFeeTxData>,
      coinbase = address(9),
    ): Promise<boolean> => {
      const stateManager = new stateQrl.StateManager()
      await stateManager.setBalance(sender, 10n ** 18n)
      await stateManager.putAccount(empty, new stateQrl.Account())
      await stateManager.putCode(failing, new Uint8Array([0xfe]))
      await qrl.runTx({
        tx: tx({ gasFeeCap: 100n, ...data }),
        stateManager,
        sender,
        context: { chainId: 1n, baseFee: 7n, noBaseFee: false, coinbase },
      })
      return stateManager.accountExists(empty)
    }

    assert.isFalse(await emptyIsLeftBy({ to: empty }))
    assert.isFalse(await emptyIsLeftBy({ to: empty, data: new Uint8Array([1, 2]) }))
    assert.isTrue(await emptyIsLeftBy({ to: empty, value: 5n }))
    assert.isTrue(await emptyIsLeftBy({ to: address(4) }))

    // As the coinbase, it is touched by a fee of nothing, also of a
    // transaction that fails, and kept by a fee.
    assert.isFalse(await emptyIsLeftBy({ gasTipCap: 0n }, empty))
    assert.isFalse(await emptyIsLeftBy({ gasTipCap: 5n, gasFeeCap: 7n }, empty))
    assert.isFalse(await emptyIsLeftBy({ gasTipCap: 0n, to: failing }, empty))
    assert.isTrue(await emptyIsLeftBy({ gasTipCap: 2n }, empty))
  })

  it('refuses a transaction that does not fit in the gas its block has left', async () => {
    // From go-qrl: the gas limit of a transaction is taken out of the gas of
    // its block, after the funds of the sender are checked and before the
    // intrinsic gas is, and what the transaction does not use goes back.
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 10n ** 18n)
    const context = { chainId: 1n, baseFee: 7n, noBaseFee: false, gasLimit: 100000n }
    const fees = { gasTipCap: 2n, gasFeeCap: 100n }
    const refusal = async (
      data: Partial<txQrl.DynamicFeeTxData>,
      blockGasUsed?: bigint,
      from = sender,
    ): Promise<string> => {
      try {
        await qrl.runTx({
          tx: tx({ ...fees, nonce: await stateManager.getNonce(from), ...data }),
          stateManager,
          sender: from,
          context,
          blockGasUsed,
        })
      } catch (error) {
        return (error as qrl.RunTxError).code
      }
      return 'ran'
    }

    assert.strictEqual(await refusal({ gasLimit: 50000n }, 50001n), 'GAS_LIMIT_REACHED')
    assert.strictEqual(await refusal({ gasLimit: 100001n }, 0n), 'GAS_LIMIT_REACHED')
    assert.strictEqual(await refusal({ gasLimit: 20000n }, 90000n), 'GAS_LIMIT_REACHED')
    assert.strictEqual(
      await refusal({ gasLimit: 50000n }, 50001n, address(3)),
      'INSUFFICIENT_FUNDS',
    )
    assert.strictEqual(await stateManager.getNonce(sender), 0n)
    assert.strictEqual(await stateManager.getBalance(sender), 10n ** 18n)

    // It fits exactly, and uses 21000 of what it was given.
    assert.strictEqual(await refusal({ gasLimit: 50000n }, 50000n), 'ran')
    assert.strictEqual(await refusal({ gasLimit: 79000n }, 21000n), 'ran')
    assert.strictEqual(await refusal({ gasLimit: 79001n }, 42000n), 'GAS_LIMIT_REACHED')
    // Without the gas used in the block, the block is not looked at.
    assert.strictEqual(await refusal({ gasLimit: 200000n }), 'ran')
  })

  it('rejects fee cap below base fee or priority tip', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)

    await assertRejects(
      () =>
        qrl.runTx({
          tx: tx({ gasFeeCap: 1n }),
          stateManager,
          sender,
          context: { chainId: 1n, baseFee: 2n, noBaseFee: false },
        }),
      'FEE_CAP_BELOW_BASE_FEE',
    )
    // go-qrl takes a fee cap below the tip in a transaction, and refuses the
    // transaction when it is run.
    await assertRejects(
      () =>
        qrl.runTx({
          tx: tx({ gasFeeCap: 1n, gasTipCap: 2n }),
          stateManager,
          sender,
          context: { chainId: 1n, baseFee: 0n, noBaseFee: false },
        }),
      'FEE_CAP_BELOW_TIP',
    )
    assert.strictEqual(await stateManager.getNonce(sender), 0n)
    assert.strictEqual(await stateManager.getBalance(sender), 1000n)
  })

  it('allows explicit nonce validation bypass for local tooling', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)
    await stateManager.setNonce(sender, 5n)

    const result = await qrl.runTx({
      tx: tx({ nonce: 0n }),
      stateManager,
      sender,
      context: { chainId: 1n },
      skipNonce: true,
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(await stateManager.getNonce(sender), 6n)
  })

  it('rejects a sender that has code as go-qrl does', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)
    await stateManager.putCode(sender, new Uint8Array([0x00]))

    await assertRejects(
      () => qrl.runTx({ tx: tx(), stateManager, sender, context: { chainId: 1n } }),
      'SENDER_NOT_EOA',
    )
    assert.strictEqual(await stateManager.getNonce(sender), 0n)
    assert.strictEqual(await stateManager.getBalance(sender), 1000n)

    // go-qrl leaves the check out, with that of the nonce, for a call that is
    // only simulated.
    const result = await qrl.runTx({
      tx: tx(),
      stateManager,
      sender,
      context: { chainId: 1n },
      skipNonce: true,
    })

    assert.strictEqual(result.status, 1)
  })

  it('executes a call, increments nonce, transfers value, and returns data', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const receiver = address(2)
    await stateManager.setBalance(sender, 1000n)
    await stateManager.putCode(
      receiver,
      new Uint8Array([0x60, 0x2a, 0x60, 0x00, 0x52, 0x60, 0x40, 0x60, 0x00, 0xf3]),
    )

    const result = await qrl.runTx({
      tx: tx({ to: receiver, value: 7n }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.returnValue.length, 64)
    assert.strictEqual(result.returnValue[63], 0x2a)
    assert.strictEqual(await stateManager.getNonce(sender), 1n)
    assert.strictEqual(await stateManager.getBalance(sender), 993n)
    assert.strictEqual(await stateManager.getBalance(receiver), 7n)
  })

  it('uses signer sender path with a fake signer', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 1000n)

    const fakeSigner: txQrl.Signer = {
      chainId: 1n,
      hash: (transaction) => transaction.getMessageToSign(),
      verify: () => true,
      sender: () => sender,
    }

    const result = await qrl.runTx({
      tx: tx(),
      stateManager,
      signer: fakeSigner,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(await stateManager.getNonce(sender), 1n)
  })

  it('returns status 0 and rolls state back when execution reverts', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const receiver = address(2)
    await stateManager.setBalance(sender, 1000n)
    await stateManager.putCode(receiver, new Uint8Array([0x60, 0x00, 0x60, 0x00, 0xfd]))

    const result = await qrl.runTx({
      tx: tx({ to: receiver, value: 7n }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 0)
    assert.instanceOf(result.executionError, qrvmQrl.VMRevert)
    assert.strictEqual(await stateManager.getNonce(sender), 1n)
    assert.strictEqual(await stateManager.getBalance(sender), 1000n)
    assert.strictEqual(await stateManager.getBalance(receiver), 0n)
  })

  it('charges all gas for non-revert execution errors', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const receiver = address(2)
    await stateManager.setBalance(sender, 100000n)
    await stateManager.putCode(receiver, new Uint8Array([0xfe]))

    const result = await qrl.runTx({
      tx: tx({ to: receiver, gasLimit: 50000n, gasTipCap: 1n, gasFeeCap: 1n }),
      stateManager,
      sender,
      context: { chainId: 1n, noBaseFee: true },
    })

    assert.strictEqual(result.status, 0)
    assert.instanceOf(result.executionError, qrvmQrl.VMError)
    assert.strictEqual(result.gasUsed, 50000n)
    assert.strictEqual(result.gasRemaining, 0n)
    assert.strictEqual(result.gasRefund, 0n)
    assert.strictEqual(result.totalGasSpent, 50000n)
    assert.strictEqual(await stateManager.getBalance(sender), 50000n)
  })

  it('executes through VM wrapper', async () => {
    const vm = new qrl.VM({ context: { chainId: 1n } })
    const sender = address(1)
    await vm.stateManager.setBalance(sender, 1000n)

    const result = await vm.runTx({
      tx: tx(),
      sender,
    })

    assert.strictEqual(result.status, 1)
  })

  it('applies capped QRL gas refunds to runTx results and sender balance', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const receiver = address(2)
    const key = new Uint8Array(64)
    key[63] = 1
    const value = new Uint8Array(64)
    value[63] = 0x2a
    await stateManager.setBalance(sender, 100000n)
    await stateManager.putStorage(receiver, key, value)
    await stateManager.putCode(receiver, new Uint8Array([0x5f, 0x60, 0x01, 0x55, 0x00]))

    const result = await qrl.runTx({
      tx: tx({ to: receiver, gasLimit: 50000n, gasTipCap: 1n, gasFeeCap: 1n }),
      stateManager,
      sender,
      context: { chainId: 1n, noBaseFee: true },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.gasRefund, 4800n)
    assert.strictEqual(result.gasUsed, 21205n)
    assert.strictEqual(result.gasRemaining, 28795n)
    assert.strictEqual(result.totalGasSpent, 21205n)
    assert.strictEqual(await stateManager.getBalance(sender), 78795n)
  })

  it('pays the coinbase the tip on the gas used as go-qrl does', async () => {
    const sender = address(1)
    const receiver = address(2)
    const coinbase = address(9)
    const funds = 10n ** 18n
    const slot = new Uint8Array(64)
    slot[63] = 5
    const run = async (fees: { gasFeeCap: bigint; gasTipCap: bigint }, code?: number[]) => {
      const stateManager = new stateQrl.StateManager()
      await stateManager.setBalance(sender, funds)
      if (code !== undefined) {
        await stateManager.putCode(receiver, new Uint8Array(code))
        await stateManager.putStorage(receiver, slot, new Uint8Array(64).fill(0x2a))
      }
      const result = await qrl.runTx({
        tx: tx({ to: receiver, ...fees }),
        stateManager,
        sender,
        context: { chainId: 1n, baseFee: 7n, coinbase, noBaseFee: false },
      })
      return {
        gasUsed: result.gasUsed,
        paid: funds - (await stateManager.getBalance(sender)),
        earned: await stateManager.getBalance(coinbase),
      }
    }

    // What go-qrl leaves in the accounts at a base fee of 7. A tip of 2 under
    // a fee cap of 100: the sender pays 9 for each gas, 2 of it to the coinbase.
    assert.deepEqual(await run({ gasFeeCap: 100n, gasTipCap: 2n }), {
      gasUsed: 21000n,
      paid: 189000n,
      earned: 42000n,
    })
    // A fee cap of 8 leaves a tip of 1, and one of 7 leaves none.
    assert.deepEqual(await run({ gasFeeCap: 8n, gasTipCap: 2n }), {
      gasUsed: 21000n,
      paid: 168000n,
      earned: 21000n,
    })
    assert.deepEqual(await run({ gasFeeCap: 7n, gasTipCap: 0n }), {
      gasUsed: 21000n,
      paid: 147000n,
      earned: 0n,
    })
    // A transaction that reverts pays for its gas as well.
    assert.deepEqual(
      await run({ gasFeeCap: 100n, gasTipCap: 2n }, [0x60, 0x00, 0x60, 0x00, 0xfd]),
      {
        gasUsed: 21006n,
        paid: 189054n,
        earned: 42012n,
      },
    )
    // The tip is on the gas left after the refund of a cleared storage slot.
    assert.deepEqual(
      await run({ gasFeeCap: 100n, gasTipCap: 2n }, [0x60, 0x00, 0x60, 0x05, 0x55, 0x00]),
      { gasUsed: 21206n, paid: 190854n, earned: 42412n },
    )
  })

  it('rejects transactions below intrinsic gas before charging sender', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    await stateManager.setBalance(sender, 100000n)

    await assertRejects(
      () =>
        qrl.runTx({
          tx: tx({ gasLimit: 20999n, gasTipCap: 1n, gasFeeCap: 1n }),
          stateManager,
          sender,
          context: { chainId: 1n },
        }),
      'INTRINSIC_GAS_TOO_LOW',
    )
    assert.strictEqual(await stateManager.getNonce(sender), 0n)
    assert.strictEqual(await stateManager.getBalance(sender), 100000n)
  })

  it('charges calldata and access-list intrinsic gas', async () => {
    const transaction = tx({
      data: new Uint8Array([0x00, 0x01]),
      accessList: [{ address: address(3), storageKeys: [new Uint8Array(64), new Uint8Array(64)] }],
    })

    assert.strictEqual(qrl.intrinsicGas(transaction), 27220n)
  })

  it('pre-warms QRL transaction recipient account', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const receiver = address(2)
    await stateManager.setBalance(sender, 100000n)
    await stateManager.putCode(receiver, new Uint8Array([0x30, 0x31, 0x00]))

    const result = await qrl.runTx({
      tx: tx({ to: receiver }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.gasUsed, 21102n)
  })

  it('gives the code of a transaction the PREVRANDAO and the block hashes of its block', async () => {
    const sender = address(1)
    const receiver = address(2)
    const prevRandao = BigInt(`0x${'ab'.repeat(64)}`)
    const blockHash = new Uint8Array(64).fill(0xcd)
    // PREVRANDAO and the BLOCKHASH of block 999, returned as two words.
    const code = new Uint8Array([
      ...[0x44, 0x60, 0x00, 0x52, 0x61, 0x03, 0xe7, 0x40, 0x60, 0x40, 0x52],
      ...[0x60, 0x80, 0x60, 0x00, 0xf3],
    ])
    const run = async (context: qrl.RunTxContext, qrvmContext?: { prevRandao: bigint }) => {
      const stateManager = new stateQrl.StateManager()
      await stateManager.setBalance(sender, 100000n)
      await stateManager.putCode(receiver, code)
      const result = await qrl.runTx({
        tx: tx({ to: receiver }),
        stateManager,
        sender,
        context,
        qrvm:
          qrvmContext === undefined
            ? undefined
            : new qrvmQrl.QRVM({ stateManager, context: qrvmContext }),
      })
      assert.strictEqual(result.status, 1)
      return result.returnValue
    }

    const returned = await run({
      chainId: 1n,
      blockNumber: 1000n,
      prevRandao,
      blockHashes: new Map([[999n, blockHash]]),
    })
    assert.deepEqual(returned.slice(0, 64), new Uint8Array(64).fill(0xab))
    assert.deepEqual(returned.slice(64), blockHash)

    // What the context leaves out stays as the QRVM that was passed in has it.
    const kept = await run({ chainId: 1n, blockNumber: 1000n }, { prevRandao: 7n })
    assert.strictEqual(qrvmQrl.Uint512.fromBytes(kept.slice(0, 64)).toBigInt(), 7n)
    assert.deepEqual(kept.slice(64), new Uint8Array(64))
  })

  it('runs a precompile that is the destination of a transaction as go-qrl does', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const identity = new Uint8Array(64)
    identity[63] = 0x04
    await stateManager.setBalance(sender, 100000n)

    const result = await qrl.runTx({
      tx: tx({
        to: utilQrl.Address.fromBytes(identity),
        data: new Uint8Array([0x2a, 0x2b]),
        gasLimit: 30000n,
      }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    // The gas go-qrl uses: 21032 for the transaction and 18 for the precompile.
    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.gasUsed, 21050n)
    assert.deepEqual(result.returnValue, new Uint8Array([0x2a, 0x2b]))
  })

  it('pre-warms the precompiles, the coinbase and the sender as go-qrl does', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const receiver = address(2)
    await stateManager.setBalance(sender, 100000n)
    // BALANCE of each of the addresses 1 to 8, of the coinbase and of the
    // sender, and then of address 9, which is the only cold one.
    await stateManager.putCode(
      receiver,
      new Uint8Array([
        ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((id) => [0x60, id, 0x31, 0x50]),
        ...[0x41, 0x31, 0x50, 0x32, 0x31, 0x50],
        ...[0x60, 0x09, 0x31, 0x60, 0x00, 0x52, 0x60, 0x40, 0x60, 0x00, 0xf3],
      ]),
    )

    const result = await qrl.runTx({
      tx: tx({ to: receiver }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    // The gas go-qrl uses for this transaction.
    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.gasUsed, 24666n)
  })

  it('pre-warms the addresses of the access list as go-qrl does', async () => {
    const sender = address(1)
    const receiver = address(2)
    const listed = new Uint8Array(64)
    listed[63] = 0x99
    const run = async (accessList: txQrl.AccessList) => {
      const stateManager = new stateQrl.StateManager()
      await stateManager.setBalance(sender, 100000n)
      // PUSH1 0x99 BALANCE, then return the word.
      await stateManager.putCode(
        receiver,
        new Uint8Array([0x60, 0x99, 0x31, 0x60, 0x00, 0x52, 0x60, 0x40, 0x60, 0x00, 0xf3]),
      )
      return qrl.runTx({
        tx: tx({ to: receiver, accessList }),
        stateManager,
        sender,
        context: { chainId: 1n },
      })
    }

    // The gas go-qrl uses: listing the address costs 2400 and saves 2500.
    const cold = await run([])
    const warm = await run([{ address: utilQrl.Address.fromBytes(listed), storageKeys: [] }])

    assert.strictEqual(cold.gasUsed, 23618n)
    assert.strictEqual(warm.gasUsed, 23518n)
  })

  it('pre-warms QRL access-list storage entries', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(1)
    const receiver = address(2)
    const key = new Uint8Array(64)
    key[63] = 1
    await stateManager.setBalance(sender, 100000n)
    await stateManager.putStorage(receiver, key, new Uint8Array(64).fill(0x2a))
    await stateManager.putCode(receiver, new Uint8Array([0x60, 0x01, 0x54, 0x00]))

    const result = await qrl.runTx({
      tx: tx({
        to: receiver,
        accessList: [{ address: receiver, storageKeys: [key] }],
      }),
      stateManager,
      sender,
      context: { chainId: 1n },
    })

    assert.strictEqual(result.status, 1)
    assert.strictEqual(result.gasUsed, 25403n)
  })

  it('leaves the state as it was when a transaction is refused part way', async () => {
    const stateManager = new stateQrl.StateManager()
    const sender = address(0x41)
    await stateManager.setBalance(sender, 100_000n)
    const before = await stateManager.getStateRoot()

    // The balance is not looked at first, and does not cover the value: the
    // gas was taken, 50000 at a price of 1, and the nonce went up before
    // that was found.
    await assertRejects(() =>
      qrl.runTx({
        tx: tx({ gasTipCap: 1n, gasFeeCap: 1n, value: 1_000_000n }),
        stateManager,
        sender,
        skipBalance: true,
        context: { chainId: 1n },
      }),
    )

    assert.strictEqual(await stateManager.getBalance(sender), 100_000n)
    assert.strictEqual(await stateManager.getNonce(sender), 0n)
    assert.deepEqual(await stateManager.getStateRoot(), before)
    // No checkpoint is left open either.
    await assertRejects(() => stateManager.revert())
  })
})
