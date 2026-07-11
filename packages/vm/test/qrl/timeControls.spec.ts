import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, expect, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function createProvider(options: { automine?: boolean; initialTimestamp?: bigint } = {}) {
  const sender = address(1)
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: { chainId: 1n, gasLimit: 30_000_000n, noBaseFee: true },
    automine: options.automine,
    initialTimestamp: options.initialTimestamp,
  })
  return { provider, sender }
}

async function latestTimestamp(provider: qrl.QRLLocalProvider): Promise<bigint> {
  const block = (await provider.request({
    method: 'qrl_getBlockByNumber',
    params: ['latest', false],
  })) as { timestamp: string }
  return BigInt(block.timestamp)
}

async function mine(provider: qrl.QRLLocalProvider): Promise<void> {
  await provider.request({ method: 'qrl_mine' })
}

describe('QRLLocalProvider time controls', () => {
  it('applies initialTimestamp to the genesis block', async () => {
    const { provider } = createProvider({ initialTimestamp: 1_700_000_000n })

    assert.strictEqual(await latestTimestamp(provider), 1_700_000_000n)

    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 1_700_000_001n)
  })

  it('keeps the deterministic default without options', async () => {
    const { provider } = createProvider()

    assert.strictEqual(await latestTimestamp(provider), 0n)
    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 1n)
  })

  it('returns the cumulative total from qrl_increaseTime as a decimal string', async () => {
    const { provider } = createProvider()

    const first = await provider.request({
      method: 'qrl_increaseTime',
      params: ['0xe10'],
    })
    // Deliberate upstream-parity exception: decimal string, NOT a 0x quantity.
    assert.strictEqual(first, '3600')

    const second = await provider.request({
      method: 'qrl_increaseTime',
      params: [100],
    })
    assert.strictEqual(second, '3700')
  })

  it('shifts the next block and persists through parent chaining', async () => {
    const { provider } = createProvider()

    await provider.request({ method: 'qrl_increaseTime', params: [3600] })
    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 3601n)

    // The increase is consumed; later blocks keep the shifted base.
    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 3602n)
  })

  it('sets the next block timestamp once', async () => {
    const { provider } = createProvider()

    const result = await provider.request({
      method: 'qrl_setNextBlockTimestamp',
      params: [5000],
    })
    assert.strictEqual(result, '5000')

    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 5000n)

    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 5001n)
  })

  it('rejects non-monotonic next block timestamps', async () => {
    const { provider } = createProvider({ initialTimestamp: 1000n })

    await expect(
      provider.request({ method: 'qrl_setNextBlockTimestamp', params: [1000] }),
    ).rejects.toThrow(/not greater than the next block timestamp lower bound/)

    await expect(
      provider.request({ method: 'qrl_mine', params: [{ timestamp: 999 }] }),
    ).rejects.toThrow(/not greater than the latest block timestamp/)
  })

  it('lets an override win while the pending increase survives for the block after', async () => {
    const { provider } = createProvider()

    await provider.request({ method: 'qrl_increaseTime', params: [100] })
    await provider.request({ method: 'qrl_setNextBlockTimestamp', params: [50] })

    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 50n)

    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 151n)
  })

  it('restores pending time state on snapshot revert', async () => {
    const { provider } = createProvider()

    const snapshotId = (await provider.request({ method: 'qrl_snapshot' })) as string
    await provider.request({ method: 'qrl_increaseTime', params: [500] })
    await provider.request({ method: 'qrl_revert', params: [snapshotId] })

    await mine(provider)
    assert.strictEqual(await latestTimestamp(provider), 1n)

    // The cumulative counter is also snapshot-scoped.
    const total = await provider.request({ method: 'qrl_increaseTime', params: [7] })
    assert.strictEqual(total, '7')
  })

  it('executes automined transactions in the shifted block', async () => {
    const { provider, sender } = createProvider()

    await provider.request({ method: 'qrl_increaseTime', params: [3600] })
    const txHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          to: address(2).toString(),
          value: '0x1',
          gas: '0x5208',
          maxFeePerGas: '0x0',
          maxPriorityFeePerGas: '0x0',
        },
      ],
    })) as string

    const receipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [txHash],
    })) as { blockNumber: string; status: string }
    assert.strictEqual(receipt.status, '0x1')
    assert.strictEqual(await latestTimestamp(provider), 3601n)
  })
})
