import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, expect, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

// Runtime: MSTORE(0, 42); REVERT(args=[0..64)) — reverts with a 64-byte
// payload ending in 0x2a.
const REVERTER_RUNTIME = [0x60, 0x2a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xfd]

// Init code: CODECOPY the trailing runtime into memory and RETURN it.
function reverterDeployData(): string {
  const init = [
    0x60,
    REVERTER_RUNTIME.length,
    0x60,
    0x0a,
    0x5f,
    0x39,
    0x60,
    REVERTER_RUNTIME.length,
    0x5f,
    0xf3,
    ...REVERTER_RUNTIME,
  ]
  return `0x${init.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

function createProvider(
  options: {
    automine?: boolean
    throwOnTransactionFailures?: boolean
    throwOnCallFailures?: boolean
  } = {},
) {
  const sender = address(1)
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: { chainId: 1n, gasLimit: 30_000_000n, noBaseFee: true },
    automine: options.automine,
    throwOnTransactionFailures: options.throwOnTransactionFailures,
    throwOnCallFailures: options.throwOnCallFailures,
  })
  return { provider, sender }
}

async function deployReverter(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
): Promise<string> {
  const txHash = (await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        data: reverterDeployData(),
        gas: '0x30d40',
        maxFeePerGas: '0x0',
        maxPriorityFeePerGas: '0x0',
      },
    ],
  })) as string
  const receipt = (await provider.request({
    method: 'qrl_getTransactionReceipt',
    params: [txHash],
  })) as { status: string; contractAddress: string }
  assert.strictEqual(receipt.status, '0x1')
  return receipt.contractAddress
}

function revertingTxRequest(sender: utilQrl.QRLAddress, contract: string) {
  return {
    from: sender.toString(),
    to: contract,
    gas: '0x186a0',
    maxFeePerGas: '0x0',
    maxPriorityFeePerGas: '0x0',
  }
}

describe('QRLLocalProvider transaction failure flags', () => {
  it('throws on automined reverting transactions and keeps the receipt queryable', async () => {
    const { provider, sender } = createProvider()
    const contract = await deployReverter(provider, sender)

    let caught: qrl.QRLProviderError | undefined
    try {
      await provider.request({
        method: 'qrl_sendTransaction',
        params: [revertingTxRequest(sender, contract)],
      })
    } catch (error) {
      caught = error as qrl.QRLProviderError
    }

    assert.isDefined(caught)
    assert.strictEqual(caught!.code, -32000)
    assert.match(caught!.message, /revert/i)
    // Raw revert payload, same shape the qrl_call failure path uses.
    assert.isTrue((caught!.data as string).endsWith('2a'))
    // The hash survives the throw: the tx IS mined, the receipt exists.
    assert.match(caught!.transactionHash!, /^0x[0-9a-f]{64}$/)
    const receipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [caught!.transactionHash],
    })) as { status: string }
    assert.strictEqual(receipt.status, '0x0')
  })

  it('returns the hash silently when throwOnTransactionFailures is false', async () => {
    const { provider, sender } = createProvider({ throwOnTransactionFailures: false })
    const contract = await deployReverter(provider, sender)

    const txHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [revertingTxRequest(sender, contract)],
    })) as string

    const receipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [txHash],
    })) as { status: string }
    assert.strictEqual(receipt.status, '0x0')
  })

  it('does not throw with manual mining; the failure shows in the receipt', async () => {
    const { provider, sender } = createProvider({ automine: false })
    const deployHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          data: reverterDeployData(),
          gas: '0x30d40',
          maxFeePerGas: '0x0',
          maxPriorityFeePerGas: '0x0',
        },
      ],
    })) as string
    await provider.request({ method: 'qrl_mine' })
    const deployReceipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [deployHash],
    })) as { contractAddress: string }

    const txHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [revertingTxRequest(sender, deployReceipt.contractAddress)],
    })) as string
    await provider.request({ method: 'qrl_mine' })

    const receipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [txHash],
    })) as { status: string }
    assert.strictEqual(receipt.status, '0x0')
  })

  it('keeps throwing from qrl_call by default', async () => {
    const { provider, sender } = createProvider()
    const contract = await deployReverter(provider, sender)

    await expect(
      provider.request({
        method: 'qrl_call',
        params: [{ from: sender.toString(), to: contract, gas: '0x186a0' }],
      }),
    ).rejects.toMatchObject({ code: -32000 })
  })

  it('returns raw revert data from qrl_call when throwOnCallFailures is false', async () => {
    const { provider, sender } = createProvider({ throwOnCallFailures: false })
    const contract = await deployReverter(provider, sender)

    const result = (await provider.request({
      method: 'qrl_call',
      params: [{ from: sender.toString(), to: contract, gas: '0x186a0' }],
    })) as string

    assert.isTrue(result.endsWith('2a'))
  })
})
