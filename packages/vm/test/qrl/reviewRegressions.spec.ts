import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, expect, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function createProvider(options: { automine?: boolean } = {}) {
  const sender = address(1)
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: { chainId: 1n, gasLimit: 30_000_000n, noBaseFee: true },
    automine: options.automine,
  })
  return { provider, sender }
}

function transferRequest(sender: utilQrl.QRLAddress, nonce?: number) {
  return {
    from: sender.toString(),
    to: address(2).toString(),
    value: '0x1',
    gas: '0x5208',
    maxFeePerGas: '0x0',
    maxPriorityFeePerGas: '0x0',
    ...(nonce === undefined ? {} : { nonce }),
  }
}

function deployData(runtime: number[]): string {
  const init = [
    0x60,
    runtime.length,
    0x60,
    0x0a,
    0x5f,
    0x39,
    0x60,
    runtime.length,
    0x5f,
    0xf3,
    ...runtime,
  ]
  return `0x${init.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

// Runtime: SSTORE(0, TIMESTAMP); STOP — records the block timestamp the
// transaction actually executed under.
const TIMESTAMP_RECORDER_RUNTIME = [0x42, 0x5f, 0x55, 0x00]

// Runtime: revert unless 100 < TIMESTAMP.
const AFTER_100_RUNTIME = [0x42, 0x60, 0x64, 0x10, 0x60, 0x0a, 0x57, 0x5f, 0x5f, 0xfd, 0x5b, 0x00]

async function latestBlock(provider: qrl.QRLLocalProvider) {
  return (await provider.request({
    method: 'qrl_getBlockByNumber',
    params: ['latest', false],
  })) as { number: string; timestamp: string }
}

describe('review regressions', () => {
  it('F01: concurrent transactions are serialized into consistent blocks', async () => {
    const { provider, sender } = createProvider()

    const [hashA, hashB] = (await Promise.all([
      provider.request({ method: 'qrl_sendTransaction', params: [transferRequest(sender)] }),
      provider.request({ method: 'qrl_sendTransaction', params: [transferRequest(sender)] }),
    ])) as [string, string]

    assert.notStrictEqual(hashA, hashB)
    assert.strictEqual(await provider.request({ method: 'qrl_blockNumber' }), '0x2')
    assert.strictEqual(
      await provider.request({
        method: 'qrl_getTransactionCount',
        params: [sender.toString(), 'latest'],
      }),
      '0x2',
    )
    for (const hash of [hashA, hashB]) {
      const receipt = (await provider.request({
        method: 'qrl_getTransactionReceipt',
        params: [hash],
      })) as { status: string }
      assert.strictEqual(receipt.status, '0x1')
    }
  })

  it('F02: mined header matches the context pending transactions executed under', async () => {
    const { provider, sender } = createProvider({ automine: false })

    await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          data: deployData(TIMESTAMP_RECORDER_RUNTIME),
          gas: '0x30d40',
          maxFeePerGas: '0x0',
          maxPriorityFeePerGas: '0x0',
        },
      ],
    })
    await provider.request({ method: 'qrl_mine' })
    const deployReceipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [
        (
          (await provider.request({
            method: 'qrl_getBlockByNumber',
            params: ['latest', true],
          })) as { transactions: Array<{ hash: string }> }
        ).transactions[0].hash,
      ],
    })) as { contractAddress: string }

    // Queue the recording tx FIRST, then try to move time — the frozen
    // pending context must win so storage equals the mined header.
    await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          to: deployReceipt.contractAddress,
          gas: '0x186a0',
          maxFeePerGas: '0x0',
          maxPriorityFeePerGas: '0x0',
        },
      ],
    })
    await provider.request({ method: 'qrl_setNextBlockTimestamp', params: [100] })
    await provider.request({ method: 'qrl_mine' })

    const block = await latestBlock(provider)
    const recorded = (await provider.request({
      method: 'qrl_getStorageAt',
      params: [deployReceipt.contractAddress, `0x${'0'.repeat(64)}`, 'latest'],
    })) as string
    assert.strictEqual(BigInt(recorded), BigInt(block.timestamp))
    assert.notStrictEqual(BigInt(block.timestamp), 100n)

    // The armed timestamp applies to the NEXT block instead.
    await provider.request({ method: 'qrl_mine' })
    assert.strictEqual(BigInt((await latestBlock(provider)).timestamp), 100n)
  })

  it('F02: explicit mine options are rejected while transactions are pending', async () => {
    const { provider, sender } = createProvider({ automine: false })
    await provider.request({
      method: 'qrl_sendTransaction',
      params: [transferRequest(sender)],
    })

    await expect(
      provider.request({ method: 'qrl_mine', params: [{ timestamp: 12345 }] }),
    ).rejects.toThrow(/pending transactions/)
  })

  it('F03: qrl_estimateGas honors the next block timestamp', async () => {
    const { provider, sender } = createProvider()
    const deployHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          data: deployData(AFTER_100_RUNTIME),
          gas: '0x30d40',
          maxFeePerGas: '0x0',
          maxPriorityFeePerGas: '0x0',
        },
      ],
    })) as string
    const receipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [deployHash],
    })) as { contractAddress: string }

    const request = { from: sender.toString(), to: receipt.contractAddress }

    // Too early: the contract reverts, so estimation fails.
    await expect(
      provider.request({ method: 'qrl_estimateGas', params: [request] }),
    ).rejects.toMatchObject({ code: -32000 })

    // After arming the next block timestamp, estimation must see it.
    await provider.request({ method: 'qrl_setNextBlockTimestamp', params: [101] })
    const estimated = (await provider.request({
      method: 'qrl_estimateGas',
      params: [request],
    })) as string
    assert.isTrue(BigInt(estimated) > 21000n)

    // And the estimated transaction indeed succeeds in that block.
    const txHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [{ ...request, gas: estimated, maxFeePerGas: '0x0', maxPriorityFeePerGas: '0x0' }],
    })) as string
    const txReceipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [txHash],
    })) as { status: string }
    assert.strictEqual(txReceipt.status, '0x1')
  })

  it('F05: debug_traceCall honors the limit config and rejects unknown tags', async () => {
    const { provider, sender } = createProvider()
    const deployHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          data: deployData([0x60, 0x2a, 0x5f, 0x52, 0x00]),
          gas: '0x30d40',
          maxFeePerGas: '0x0',
          maxPriorityFeePerGas: '0x0',
        },
      ],
    })) as string
    const receipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [deployHash],
    })) as { contractAddress: string }
    const request = {
      from: sender.toString(),
      to: receipt.contractAddress,
      gas: '0x186a0',
    }

    const limited = (await provider.request({
      method: 'debug_traceCall',
      params: [request, 'latest', { disableStack: true, limit: 2 }],
    })) as { structLogs: unknown[] }
    assert.lengthOf(limited.structLogs, 2)

    await expect(
      provider.request({ method: 'debug_traceCall', params: [request, '0x0'] }),
    ).rejects.toMatchObject({ code: -32602 })
  })
})
