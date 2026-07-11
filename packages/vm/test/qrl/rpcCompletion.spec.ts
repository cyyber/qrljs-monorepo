import { qrl as txQrl } from '@theqrl/tx'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, expect, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

const LOG_TOPIC = '0x' + '00'.repeat(63) + '7b'
const WRONG_TOPIC = '0x' + '00'.repeat(63) + '7c'

// Runtime: MSTORE(0, 42); LOG1(args=[0..64), topic=123); STOP.
const LOGGER_RUNTIME = [0x60, 0x2a, 0x5f, 0x52, 0x60, 0x7b, 0x60, 0x40, 0x5f, 0xc1, 0x00]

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

/**
 * Test double for the injected raw-transaction signer: accepts any
 * transaction whose (dummy) signature starts with 0x01 and derives the
 * sender from the first public-key byte.
 */
function fakeSigner(): txQrl.QRLSigner {
  return {
    chainId: 1n,
    hash: (tx) => tx.getMessageToSign(),
    verify: (tx) => tx.signature[0] === 0x01,
    sender: (tx) => address(tx.publicKey[0]),
  }
}

function rawTransaction(options: {
  nonce?: bigint
  chainId?: bigint
  signatureByte?: number
  senderByte?: number
}): string {
  const tx = new txQrl.QRLDynamicFeeTransaction({
    chainId: options.chainId ?? 1n,
    nonce: options.nonce ?? 0n,
    gasTipCap: 0n,
    gasFeeCap: 0n,
    gasLimit: 21000n,
    to: address(9),
    value: 1n,
    data: new Uint8Array(0),
    signature: new Uint8Array([options.signatureByte ?? 0x01, 0x02, 0x03]),
    publicKey: new Uint8Array([options.senderByte ?? 1, 0x0b]),
  })
  let hex = ''
  for (const byte of tx.serialize()) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return `0x${hex}`
}

function createProvider(options: { automine?: boolean; withSigner?: boolean } = {}) {
  const sender = address(1)
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: { chainId: 1n, gasLimit: 30_000_000n, noBaseFee: true },
    automine: options.automine,
    rawTransactionSigner: options.withSigner === true ? fakeSigner() : undefined,
  })
  return { provider, sender }
}

async function deployLogger(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
): Promise<string> {
  const txHash = (await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        data: deployData(LOGGER_RUNTIME),
        gas: '0x30d40',
        maxFeePerGas: '0x0',
        maxPriorityFeePerGas: '0x0',
      },
    ],
  })) as string
  const receipt = (await provider.request({
    method: 'qrl_getTransactionReceipt',
    params: [txHash],
  })) as { contractAddress: string }
  return receipt.contractAddress
}

async function poke(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
  to: string,
): Promise<void> {
  await provider.request({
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
  })
}

describe('RPC completion: filters, pending pool, raw transactions', () => {
  it('7.1: log filter reports only the delta since the last poll', async () => {
    const { provider, sender } = createProvider()
    const logger = await deployLogger(provider, sender)

    const filterId = (await provider.request({
      method: 'qrl_newFilter',
      params: [{ address: logger }],
    })) as string

    await poke(provider, sender, logger)
    const first = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as unknown[]
    assert.lengthOf(first, 1)

    const second = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as unknown[]
    assert.lengthOf(second, 0)

    await poke(provider, sender, logger)
    await poke(provider, sender, logger)
    const third = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as unknown[]
    assert.lengthOf(third, 2)
  })

  it('7.1: getFilterLogs returns the full matching set', async () => {
    const { provider, sender } = createProvider()
    const logger = await deployLogger(provider, sender)

    const filterId = (await provider.request({
      method: 'qrl_newFilter',
      params: [{ address: logger, fromBlock: '0x0' }],
    })) as string

    await poke(provider, sender, logger)
    await poke(provider, sender, logger)
    await provider.request({ method: 'qrl_getFilterChanges', params: [filterId] })

    const all = (await provider.request({
      method: 'qrl_getFilterLogs',
      params: [filterId],
    })) as unknown[]
    assert.lengthOf(all, 2)
  })

  it('7.1: honors address, topic alternatives, and block ranges', async () => {
    const { provider, sender } = createProvider()
    const firstLogger = await deployLogger(provider, sender)
    const secondLogger = await deployLogger(provider, sender)

    await poke(provider, sender, firstLogger)
    const fromBlock = (await provider.request({ method: 'qrl_blockNumber' })) as string
    await poke(provider, sender, secondLogger)
    const toBlock = (await provider.request({ method: 'qrl_blockNumber' })) as string
    await poke(provider, sender, firstLogger)

    const rangedFilter = (await provider.request({
      method: 'qrl_newFilter',
      params: [
        {
          fromBlock,
          toBlock,
          address: [firstLogger, secondLogger],
          topics: [[WRONG_TOPIC, LOG_TOPIC]],
        },
      ],
    })) as string
    const ranged = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [rangedFilter],
    })) as Array<{ address: string; topics: string[] }>
    assert.lengthOf(ranged, 2)
    assert.deepEqual(
      ranged.map((log) => log.address),
      [firstLogger, secondLogger],
    )
    assert.isTrue(ranged.every((log) => log.topics[0] === LOG_TOPIC))

    const firstOnlyFilter = (await provider.request({
      method: 'qrl_newFilter',
      params: [{ fromBlock: 'earliest', address: firstLogger, topics: [LOG_TOPIC] }],
    })) as string
    const firstOnly = (await provider.request({
      method: 'qrl_getFilterLogs',
      params: [firstOnlyFilter],
    })) as Array<{ address: string }>
    assert.lengthOf(firstOnly, 2)
    assert.isTrue(firstOnly.every((log) => log.address === firstLogger))

    const wrongTopicFilter = (await provider.request({
      method: 'qrl_newFilter',
      params: [{ fromBlock: 'earliest', topics: [WRONG_TOPIC] }],
    })) as string
    assert.lengthOf(
      (await provider.request({
        method: 'qrl_getFilterLogs',
        params: [wrongTopicFilter],
      })) as unknown[],
      0,
    )
  })

  it('7.1: block filter reports new block hashes and survives reverts', async () => {
    const { provider } = createProvider()

    const filterId = (await provider.request({
      method: 'qrl_newBlockFilter',
    })) as string

    const snapshotId = (await provider.request({ method: 'qrl_snapshot' })) as string
    await provider.request({ method: 'qrl_mine' })
    await provider.request({ method: 'qrl_mine' })

    const changes = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as string[]
    assert.lengthOf(changes, 2)

    // Revert below the filter cursor: the filter clamps and keeps working.
    await provider.request({ method: 'qrl_revert', params: [snapshotId] })
    // Shift time so the re-mined block differs from the reverted one (the
    // deterministic chain would otherwise reproduce the same hash).
    await provider.request({ method: 'qrl_increaseTime', params: [7] })
    await provider.request({ method: 'qrl_mine' })
    const afterRevert = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as string[]
    assert.lengthOf(afterRevert, 1)
    assert.notInclude(changes, afterRevert[0])
  })

  it('7.1: log filter follows the replacement chain after a deep revert', async () => {
    const { provider, sender } = createProvider()
    const logger = await deployLogger(provider, sender)
    const snapshotId = (await provider.request({ method: 'qrl_snapshot' })) as string

    await provider.request({ method: 'qrl_mine' })
    await provider.request({ method: 'qrl_mine' })
    const filterId = (await provider.request({
      method: 'qrl_newFilter',
      params: [{ address: logger }],
    })) as string

    await poke(provider, sender, logger)
    assert.lengthOf(
      (await provider.request({
        method: 'qrl_getFilterChanges',
        params: [filterId],
      })) as unknown[],
      1,
    )

    await provider.request({ method: 'qrl_revert', params: [snapshotId] })
    await poke(provider, sender, logger)
    assert.lengthOf(
      (await provider.request({
        method: 'qrl_getFilterChanges',
        params: [filterId],
      })) as unknown[],
      1,
    )
  })

  it('7.1: pending transaction filter reports each pending hash once', async () => {
    const { provider, sender } = createProvider({ automine: false })

    const filterId = (await provider.request({
      method: 'qrl_newPendingTransactionFilter',
    })) as string
    const snapshotId = (await provider.request({ method: 'qrl_snapshot' })) as string
    const request = {
      from: sender.toString(),
      to: address(2).toString(),
      value: '0x1',
      gas: '0x5208',
      maxFeePerGas: '0x0',
      maxPriorityFeePerGas: '0x0',
    }

    const originalHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [request],
    })) as string

    const first = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as string[]
    assert.lengthOf(first, 1)

    const second = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as string[]
    assert.lengthOf(second, 0)

    await provider.request({ method: 'qrl_revert', params: [snapshotId] })
    const reintroducedHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [request],
    })) as string
    assert.strictEqual(reintroducedHash, originalHash)

    const afterRevert = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as string[]
    assert.deepEqual(afterRevert, [originalHash])
  })

  it('7.1: uninstall and unknown filter ids behave like go-qrl', async () => {
    const { provider } = createProvider()

    const filterId = (await provider.request({ method: 'qrl_newBlockFilter' })) as string
    assert.isTrue(await provider.request({ method: 'qrl_uninstallFilter', params: [filterId] }))
    assert.isFalse(await provider.request({ method: 'qrl_uninstallFilter', params: [filterId] }))

    await expect(
      provider.request({ method: 'qrl_getFilterChanges', params: [filterId] }),
    ).rejects.toMatchObject({ code: -32000 })
  })

  it('7.2: qrl_pendingTransactions lists queued transactions with null block fields', async () => {
    const { provider, sender } = createProvider({ automine: false })

    assert.lengthOf((await provider.request({ method: 'qrl_pendingTransactions' })) as unknown[], 0)

    await provider.request({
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
    })

    const pending = (await provider.request({
      method: 'qrl_pendingTransactions',
    })) as Array<{ from: string; blockHash: unknown; blockNumber: unknown }>
    assert.lengthOf(pending, 1)
    assert.strictEqual(pending[0].from, sender.toString())
    assert.isNull(pending[0].blockHash)
    assert.isNull(pending[0].blockNumber)

    await provider.request({ method: 'qrl_mine' })
    assert.lengthOf((await provider.request({ method: 'qrl_pendingTransactions' })) as unknown[], 0)
  })

  it('7.3: accepts a signed raw transaction through the injected signer', async () => {
    const { provider, sender } = createProvider({ withSigner: true })

    const txHash = (await provider.request({
      method: 'qrl_sendRawTransaction',
      params: [rawTransaction({})],
    })) as string

    const receipt = (await provider.request({
      method: 'qrl_getTransactionReceipt',
      params: [txHash],
    })) as { status: string; from?: string }
    assert.strictEqual(receipt.status, '0x1')
    assert.strictEqual(
      await provider.request({
        method: 'qrl_getBalance',
        params: [address(9).toString(), 'latest'],
      }),
      '0x1',
    )
    assert.strictEqual(receipt.from, sender.toString())
  })

  it('7.3: rejects bad signatures, wrong chain ids, wrong nonces, and replays', async () => {
    const { provider } = createProvider({ withSigner: true })

    await expect(
      provider.request({
        method: 'qrl_sendRawTransaction',
        params: [rawTransaction({ signatureByte: 0x02 })],
      }),
    ).rejects.toMatchObject({ code: -32000 })

    await expect(
      provider.request({
        method: 'qrl_sendRawTransaction',
        params: [rawTransaction({ chainId: 7n })],
      }),
    ).rejects.toMatchObject({ code: -32000 })

    await expect(
      provider.request({
        method: 'qrl_sendRawTransaction',
        params: [rawTransaction({ nonce: 7n })],
      }),
    ).rejects.toMatchObject({ code: -32000 })

    const raw = rawTransaction({})
    await provider.request({ method: 'qrl_sendRawTransaction', params: [raw] })
    // Replay: the nonce inside the payload is now stale.
    await expect(
      provider.request({ method: 'qrl_sendRawTransaction', params: [raw] }),
    ).rejects.toMatchObject({ code: -32000 })
  })

  it('7.3: fails with a clear error when no signer is configured', async () => {
    const { provider } = createProvider()

    await expect(
      provider.request({ method: 'qrl_sendRawTransaction', params: [rawTransaction({})] }),
    ).rejects.toMatchObject({ code: -32000 })
  })

  it('7.3: converts signer failures into stable provider errors', async () => {
    const sender = address(1)
    const provider = new qrl.QRLLocalProvider({
      accounts: [{ address: sender, balance: 10n ** 18n }],
      rawTransactionSigner: {
        chainId: 1n,
        hash: (tx) => tx.getMessageToSign(),
        verify: () => {
          throw new Error('cryptography implementation detail')
        },
        sender: () => sender,
      },
    })

    await expect(
      provider.request({
        method: 'qrl_sendRawTransaction',
        params: [rawTransaction({})],
      }),
    ).rejects.toMatchObject({
      code: -32000,
      message: 'QRL transaction signature verification failed',
    })
  })
})
