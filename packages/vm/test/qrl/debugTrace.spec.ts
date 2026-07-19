import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, expect, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function precompileAddress(id: number): utilQrl.QRLAddress {
  const bytes = new Uint8Array(64)
  bytes[63] = id
  return utilQrl.QRLAddress.fromBytes(bytes)
}

function pushAddress(addr: utilQrl.QRLAddress): number[] {
  return [0x9f, ...addr.toBytes()]
}

// Runtime: PUSH1 42; PUSH0; MSTORE; STOP
const SIMPLE_RUNTIME = [0x60, 0x2a, 0x5f, 0x52, 0x00]

// Runtime: CALL(gas, target, 0, args=[], ret=[]); STOP
function callRuntime(target: utilQrl.QRLAddress, gas = 0x1000): number[] {
  return [
    0x5f,
    0x5f,
    0x5f,
    0x5f,
    0x5f,
    ...pushAddress(target),
    0x61,
    (gas >> 8) & 0xff,
    gas & 0xff,
    0xf1,
    0x00,
  ]
}

// Runtime: MSTORE(0, 42); REVERT(args=[0..64))
const REVERTER_RUNTIME = [0x60, 0x2a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xfd]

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

function createProvider() {
  const sender = address(1)
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: { chainId: 1n, gasLimit: 30_000_000n, noBaseFee: true },
    throwOnTransactionFailures: false,
  })
  return { provider, sender }
}

async function deploy(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
  runtime: number[],
): Promise<string> {
  const txHash = (await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        data: deployData(runtime),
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

async function sendTo(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
  to: string,
): Promise<string> {
  return (await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        to,
        gas: '0x186a0',
        maxFeePerGas: '0x0',
        maxPriorityFeePerGas: '0x0',
      },
    ],
  })) as string
}

describe('QRLLocalProvider debug tracing', () => {
  it('traces a call with go-qrl-shaped structLogs', async () => {
    const { provider, sender } = createProvider()
    const contract = await deploy(provider, sender, SIMPLE_RUNTIME)

    const trace = (await provider.request({
      method: 'debug_traceCall',
      params: [{ from: sender.toString(), to: contract, gas: '0x186a0' }],
    })) as {
      failed: boolean
      structLogs: Array<{
        pc: number
        op: string
        depth: number
        gasCost: number
        stack: string[]
      }>
    }

    assert.isFalse(trace.failed)
    // depth is 1-based like go-qrl's tracer output.
    assert.deepEqual(
      trace.structLogs.map((log) => [log.pc, log.op, log.depth]),
      [
        [0, 'PUSH1', 1],
        [2, 'PUSH0', 1],
        [3, 'MSTORE', 1],
        [4, 'STOP', 1],
      ],
    )
    // Frame-final ops report gasCost 0 (go-qrl behavior for STOP).
    assert.strictEqual(trace.structLogs.at(-1)?.gasCost, 0)
    // Stack before MSTORE holds [42, 0].
    assert.deepEqual(trace.structLogs[2].stack, ['0x2a', '0x0'])
  })

  it('replays a historical transaction after later blocks were mined', async () => {
    const { provider, sender } = createProvider()
    const contract = await deploy(provider, sender, SIMPLE_RUNTIME)
    const txHash = await sendTo(provider, sender, contract)

    // Bury the transaction under a few more blocks.
    await provider.request({ method: 'qrl_mine' })
    await provider.request({ method: 'qrl_mine' })

    const trace = (await provider.request({
      method: 'debug_traceTransaction',
      params: [txHash, { disableStack: true }],
    })) as { failed: boolean; structLogs: Array<{ op: string; stack?: string[] }> }

    assert.isFalse(trace.failed)
    assert.strictEqual(trace.structLogs.length, 4)
    assert.strictEqual(trace.structLogs[0].op, 'PUSH1')
    assert.isUndefined(trace.structLogs[0].stack)
  })

  it('marks failed transactions and keeps the revert payload', async () => {
    const { provider, sender } = createProvider()
    const contract = await deploy(provider, sender, REVERTER_RUNTIME)
    const txHash = await sendTo(provider, sender, contract)

    const trace = (await provider.request({
      method: 'debug_traceTransaction',
      params: [txHash],
    })) as { failed: boolean; returnValue: string; structLogs: Array<{ op: string }> }

    assert.isTrue(trace.failed)
    assert.isTrue(trace.returnValue.endsWith('2a'))
    assert.strictEqual(trace.structLogs.at(-1)?.op, 'REVERT')
  })

  it('shows depth 1 steps for nested calls', async () => {
    const { provider, sender } = createProvider()
    const inner = await deploy(provider, sender, SIMPLE_RUNTIME)
    const outer = await deploy(provider, sender, callRuntime(utilQrl.QRLAddress.fromString(inner)))
    const txHash = await sendTo(provider, sender, outer)

    const trace = (await provider.request({
      method: 'debug_traceTransaction',
      params: [txHash, { disableStack: true }],
    })) as { structLogs: Array<{ depth: number }> }

    assert.isTrue(trace.structLogs.some((log) => log.depth === 1))
    assert.isTrue(trace.structLogs.some((log) => log.depth === 2))
  })

  it('builds a frame tree with the revert pc for failing frames', async () => {
    const { provider, sender } = createProvider()
    const reverter = await deploy(provider, sender, REVERTER_RUNTIME)
    const outer = await deploy(
      provider,
      sender,
      callRuntime(utilQrl.QRLAddress.fromString(reverter)),
    )
    const txHash = await sendTo(provider, sender, outer)

    const root = await provider.traceTransactionFrames(txHash)

    assert.strictEqual(root.kind, 'call')
    assert.strictEqual(root.children.length, 1)
    const nested = root.children[0]
    assert.strictEqual(nested.kind, 'call')
    assert.strictEqual(nested.target?.toString(), reverter)
    assert.isDefined(nested.errorMessage)
    // REVERT sits at pc 7 of the reverter runtime.
    assert.strictEqual(nested.lastPc, 7)
    assert.deepEqual([...nested.code!], REVERTER_RUNTIME)
    assert.isTrue(root.steps.includes(nested))
    assert.deepEqual(
      nested.steps.filter((step) => 'pc' in step).map((step) => step.pc),
      [0, 2, 3, 4, 6, 7],
    )
  })

  it('traces failed deployment estimation against latest and pending state', async () => {
    const { provider, sender } = createProvider()
    const request = {
      from: sender.toString(),
      data: '0x5f5ffd',
      gas: '0x186a0',
      maxFeePerGas: '0x0',
      maxPriorityFeePerGas: '0x0',
    }

    for (const blockTag of ['latest', 'pending']) {
      const root = await provider.traceEstimateGasFrames(request, blockTag)
      assert.strictEqual(root.kind, 'create')
      assert.strictEqual(root.lastPc, 2)
      assert.isDefined(root.errorMessage)
      assert.deepEqual([...root.code!], [0x5f, 0x5f, 0xfd])
    }
  })

  it('marks failed native precompile frames', async () => {
    const { provider, sender } = createProvider()
    const target = precompileAddress(2)
    const outer = await deploy(provider, sender, callRuntime(target, 1))
    const txHash = await sendTo(provider, sender, outer)

    const root = await provider.traceTransactionFrames(txHash)
    assert.strictEqual(root.children.length, 1)
    const precompile = root.children[0]
    assert.isDefined(precompile.errorMessage)
    assert.strictEqual(precompile.precompile?.toString(), target.toString())
  })

  it('captures memory when enabled and honors config rejections', async () => {
    const { provider, sender } = createProvider()
    const contract = await deploy(provider, sender, SIMPLE_RUNTIME)
    const request = { from: sender.toString(), to: contract, gas: '0x186a0' }

    await expect(
      provider.request({
        method: 'debug_traceCall',
        params: [request, 'latest', { tracer: 'callTracer' }],
      }),
    ).rejects.toMatchObject({ code: -32602 })

    await expect(
      provider.request({
        method: 'debug_traceCall',
        params: [request, 'latest', { disableStorage: false }],
      }),
    ).rejects.toMatchObject({ code: -32602 })

    const withMemory = (await provider.request({
      method: 'debug_traceCall',
      params: [request, 'latest', { disableStack: true, enableMemory: true }],
    })) as { structLogs: Array<{ op: string; memory?: string[] }> }
    // After MSTORE(0, 42) the single 64-byte memory word (go-qrl chunking)
    // ends in 2a.
    const afterStore = withMemory.structLogs.find((log) => log.op === 'STOP')
    assert.isDefined(afterStore?.memory)
    assert.lengthOf(afterStore!.memory!, 1)
    assert.strictEqual(afterStore!.memory![0].length, 128)
    assert.strictEqual(afterStore!.memory![0].slice(-2), '2a')
  })

  it('drops retained pre-block states on snapshot revert', async () => {
    const { provider, sender } = createProvider()
    const contract = await deploy(provider, sender, SIMPLE_RUNTIME)

    const snapshotId = (await provider.request({ method: 'qrl_snapshot' })) as string
    const txHash = await sendTo(provider, sender, contract)
    await provider.request({ method: 'qrl_revert', params: [snapshotId] })

    await expect(
      provider.request({ method: 'debug_traceTransaction', params: [txHash] }),
    ).rejects.toMatchObject({ code: -32000 })
  })
})
