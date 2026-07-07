import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

const CONSOLE = utilQrl.QRL_CONSOLE_LOG_ADDRESS

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

// Runtime: MSTORE(0, 42); STATICCALL(gas, CONSOLE, args=[0..64), ret=[]); STOP
const PROBE_RUNTIME = [
  0x60,
  0x2a,
  0x5f,
  0x52,
  0x5f,
  0x5f,
  0x60,
  0x40,
  0x5f,
  0x9f,
  ...CONSOLE.toBytes(),
  0x61,
  0x10,
  0x00,
  0xfa,
  0x00,
]

// Init code: CODECOPY the trailing runtime into memory and RETURN it.
function probeDeployData(): string {
  const init = [
    0x60,
    PROBE_RUNTIME.length,
    0x60,
    0x0a,
    0x5f,
    0x39,
    0x60,
    PROBE_RUNTIME.length,
    0x5f,
    0xf3,
    ...PROBE_RUNTIME,
  ]
  return `0x${init.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

function createProvider(sender: utilQrl.QRLAddress, options: { automine?: boolean } = {}) {
  const received: Uint8Array[] = []
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: { chainId: 1n, gasLimit: 30_000_000n, noBaseFee: true },
    automine: options.automine,
    onConsoleLog: (input) => received.push(new Uint8Array(input)),
  })
  return { provider, received }
}

async function deployProbe(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
): Promise<string> {
  const txHash = (await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        data: probeDeployData(),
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

function assertConsolePayload(received: Uint8Array[], count: number) {
  assert.strictEqual(received.length, count)
  for (const payload of received) {
    assert.strictEqual(payload.length, 64)
    assert.strictEqual(payload[63], 0x2a)
  }
}

async function callProbe(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
  contract: string,
): Promise<string> {
  return (await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        to: contract,
        gas: '0x186a0',
        maxFeePerGas: '0x0',
        maxPriorityFeePerGas: '0x0',
      },
    ],
  })) as string
}

describe('QRLLocalProvider console logging', () => {
  it('emits console logs from executed transactions', async () => {
    const sender = address(1)
    const { provider, received } = createProvider(sender)
    const contract = await deployProbe(provider, sender)
    received.length = 0

    await callProbe(provider, sender, contract)

    assertConsolePayload(received, 1)
  })

  it('emits console logs from qrl_call', async () => {
    const sender = address(1)
    const { provider, received } = createProvider(sender)
    const contract = await deployProbe(provider, sender)
    received.length = 0

    await provider.request({
      method: 'qrl_call',
      params: [{ from: sender.toString(), to: contract, gas: '0x186a0' }],
    })

    assertConsolePayload(received, 1)
  })

  it('suppresses console logs during qrl_estimateGas', async () => {
    const sender = address(1)
    const { provider, received } = createProvider(sender)
    const contract = await deployProbe(provider, sender)
    received.length = 0

    await provider.request({
      method: 'qrl_estimateGas',
      params: [{ from: sender.toString(), to: contract }],
    })

    assert.strictEqual(received.length, 0)
  })

  it('emits pending-state logs exactly once across mining', async () => {
    const sender = address(1)
    const { provider, received } = createProvider(sender, { automine: false })
    const deployHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          data: probeDeployData(),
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
    })) as { status: string; contractAddress: string }
    assert.strictEqual(deployReceipt.status, '0x1')
    received.length = 0

    await callProbe(provider, sender, deployReceipt.contractAddress)
    assertConsolePayload(received, 1)

    await provider.request({ method: 'qrl_mine' })
    assertConsolePayload(received, 1)
  })

  it('does not change log counts across snapshot and revert', async () => {
    const sender = address(1)
    const { provider, received } = createProvider(sender)
    const contract = await deployProbe(provider, sender)
    received.length = 0

    const snapshotId = (await provider.request({ method: 'qrl_snapshot' })) as string
    await callProbe(provider, sender, contract)
    assertConsolePayload(received, 1)

    await provider.request({ method: 'qrl_revert', params: [snapshotId] })
    assertConsolePayload(received, 1)

    await callProbe(provider, sender, contract)
    assertConsolePayload(received, 2)
  })
})
