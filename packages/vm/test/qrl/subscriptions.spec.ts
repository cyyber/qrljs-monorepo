import { qrl as utilQrl } from '@theqrl/util'
import { assert, afterEach, describe, expect, it, vi } from 'vitest'

import { qrl } from '../../src/index.ts'

// Target-state tests for qrl_subscribe/qrl_unsubscribe (F4) and polling
// filter expiration (F7). Written FAILING-FIRST: they define the provider
// contract that the hardhat WebSocket layer consumes and turned green when
// the implementation landed.
//
// Contract under test:
// - options.onSubscriptionEvent receives every push notification as
//   { subscription, result } (one global listener; the transport layer maps
//   subscription ids to client connections).
// - qrl_subscribe(type[, arg]) returns a subscription id; qrl_unsubscribe(id)
//   returns true once and stops notifications.
// - options.filterNow (ms clock) drives polling-filter inactivity expiry:
//   5 minutes without getFilterChanges/getFilterLogs uninstalls the filter,
//   matching both the ETH baseline and go-qrl.

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

const LOG_TOPIC = '0x' + '00'.repeat(63) + '7b'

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

interface SubscriptionEvent {
  subscription: string
  result: unknown
}

function createProvider(options: { automine?: boolean; nowRef?: { value: number } } = {}) {
  const sender = address(1)
  const events: SubscriptionEvent[] = []
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: { chainId: 1n, gasLimit: 30_000_000n, noBaseFee: true },
    automine: options.automine,
    onSubscriptionEvent: (event: SubscriptionEvent) => {
      events.push(event)
    },
    filterNow: options.nowRef === undefined ? undefined : () => options.nowRef!.value,
  })
  return { provider, sender, events }
}

async function sendTransfer(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
): Promise<string> {
  return (await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        to: address(9).toString(),
        value: '0x1',
        gas: '0x30d40',
        maxFeePerGas: '0x0',
        maxPriorityFeePerGas: '0x0',
      },
    ],
  })) as string
}

async function deployLogger(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
): Promise<string> {
  const deployHash = (await provider.request({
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
    params: [deployHash],
  })) as { contractAddress: string }
  return receipt.contractAddress
}

async function triggerLogger(
  provider: qrl.QRLLocalProvider,
  sender: utilQrl.QRLAddress,
  contractAddress: string,
): Promise<void> {
  await provider.request({
    method: 'qrl_sendTransaction',
    params: [
      {
        from: sender.toString(),
        to: contractAddress,
        gas: '0x30d40',
        maxFeePerGas: '0x0',
        maxPriorityFeePerGas: '0x0',
      },
    ],
  })
}

const FIVE_MINUTES_MS = 5 * 60 * 1000

afterEach(() => {
  vi.useRealTimers()
})

describe('qrl_subscribe', () => {
  it('pushes newHeads notifications for every mined block', async () => {
    const { provider, events } = createProvider()

    const subscriptionId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['newHeads'],
    })) as string
    assert.match(subscriptionId, /^0x[0-9a-f]+$/)

    await provider.request({ method: 'qrl_mine' })
    await provider.request({ method: 'qrl_mine' })

    const headEvents = events.filter((e) => e.subscription === subscriptionId)
    assert.lengthOf(headEvents, 2)
    const firstHead = headEvents[0].result as Record<string, unknown>
    // go-qrl notifies with the block HEADER, not the full block: exact field
    // set of QRLBlockHeader.toJSON(), no transactions/receipts.
    assert.deepEqual(Object.keys(firstHead).sort(), [
      'baseFeePerGas',
      'extraData',
      'gasLimit',
      'gasUsed',
      'hash',
      'logsBloom',
      'miner',
      'number',
      'parentHash',
      'prevRandao',
      'receiptsRoot',
      'stateRoot',
      'timestamp',
      'transactionsRoot',
      'withdrawalsRoot',
    ])
    assert.match(firstHead.number as string, /^0x[0-9a-f]+$/)
    assert.match(firstHead.hash as string, /^0x[0-9a-f]{64}$/)
    // The two notifications must be distinct consecutive blocks.
    const secondHead = headEvents[1].result as { number: string }
    assert.notEqual(firstHead.number, secondHead.number)
  })

  it('pushes newPendingTransactions hashes, and full objects with the true flag', async () => {
    const { provider, sender, events } = createProvider({ automine: false })

    const hashesId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['newPendingTransactions'],
    })) as string
    const objectsId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['newPendingTransactions', true],
    })) as string

    const txHash = await sendTransfer(provider, sender)

    const hashEvents = events.filter((e) => e.subscription === hashesId)
    assert.lengthOf(hashEvents, 1)
    assert.equal(hashEvents[0].result, txHash)

    const objectEvents = events.filter((e) => e.subscription === objectsId)
    assert.lengthOf(objectEvents, 1)
    const txObject = objectEvents[0].result as { hash: string; from: string }
    assert.equal(txObject.hash, txHash)
    assert.equal(txObject.from.toLowerCase(), sender.toString().toLowerCase())
  })

  it('pushes matching logs filtered by address and topics', async () => {
    const { provider, sender, events } = createProvider()

    const contractAddress = await deployLogger(provider, sender)

    const matchingId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { address: contractAddress, topics: [LOG_TOPIC] }],
    })) as string
    const nonMatchingId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { address: address(7).toString() }],
    })) as string

    await triggerLogger(provider, sender, contractAddress)

    const matching = events.filter((e) => e.subscription === matchingId)
    assert.lengthOf(matching, 1)
    const log = matching[0].result as { topics: string[]; address: string }
    assert.equal(log.topics[0], LOG_TOPIC)
    assert.equal(log.address.toLowerCase(), contractAddress.toLowerCase())

    assert.lengthOf(
      events.filter((e) => e.subscription === nonMatchingId),
      0,
    )
  })

  it('honors fromBlock/toBlock bounds on log subscriptions', async () => {
    const { provider, sender, events } = createProvider()

    const contractAddress = await deployLogger(provider, sender)

    // Deploy mined block 1; the next three calls mine blocks 2, 3, 4. The
    // subscription accepts only block 3.
    const rangedId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { address: contractAddress, fromBlock: '0x3', toBlock: '0x3' }],
    })) as string

    for (let call = 0; call < 3; call++) {
      await triggerLogger(provider, sender, contractAddress)
    }

    const ranged = events.filter((e) => e.subscription === rangedId)
    assert.lengthOf(ranged, 1)
    assert.equal((ranged[0].result as { blockNumber: string }).blockNumber, '0x3')
  })

  it('rejects invalid log subscription ranges and pending bounds', async () => {
    const { provider } = createProvider()

    await expect(
      provider.request({
        method: 'qrl_subscribe',
        params: ['logs', { fromBlock: '0x5', toBlock: '0x4' }],
      }),
    ).rejects.toThrow(/fromBlock cannot be greater than toBlock/)

    await expect(
      provider.request({
        method: 'qrl_subscribe',
        params: ['logs', { fromBlock: 'pending' }],
      }),
    ).rejects.toThrow(/cannot be 'pending'/)

    // go-qrl rules: (latest, number) combinations are invalid — including
    // the implicit latest of an omitted fromBlock.
    await expect(
      provider.request({
        method: 'qrl_subscribe',
        params: ['logs', { toBlock: 'earliest' }],
      }),
    ).rejects.toThrow(/invalid block range/)

    await expect(
      provider.request({
        method: 'qrl_subscribe',
        params: ['logs', { fromBlock: 'latest', toBlock: '0x5' }],
      }),
    ).rejects.toThrow(/invalid block range/)

    // Valid go-qrl combinations still subscribe.
    await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { fromBlock: '0x2' }],
    })
    await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { fromBlock: 'latest', toBlock: 'latest' }],
    })
  })

  it('applies go-qrl wildcard and limit rules to address and topics criteria', async () => {
    const { provider, sender, events } = createProvider()
    const contractAddress = await deployLogger(provider, sender)

    // address: [] and topics [[]] / [[null, topic]] are wildcards.
    const emptyAddressId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { address: [] }],
    })) as string
    const emptyAlternativesId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { topics: [[]] }],
    })) as string
    const nullAlternativeId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { topics: [[null, '0x' + 'ff'.repeat(64)]] }],
    })) as string

    await triggerLogger(provider, sender, contractAddress)

    for (const id of [emptyAddressId, emptyAlternativesId, nullAlternativeId]) {
      assert.lengthOf(
        events.filter((e) => e.subscription === id),
        1,
      )
    }

    // Limits: at most 4 topic positions and 1000 alternatives per position.
    await expect(
      provider.request({
        method: 'qrl_subscribe',
        params: ['logs', { topics: [null, null, null, null, null] }],
      }),
    ).rejects.toThrow(/at most 4 topic positions/)

    const tooManyAlternatives = Array.from(
      { length: 1001 },
      (_, index) => '0x' + index.toString(16).padStart(128, '0'),
    )
    await expect(
      provider.request({
        method: 'qrl_getLogs',
        params: [{ topics: [tooManyAlternatives] }],
      }),
    ).rejects.toThrow(/at most 1000 topic alternatives/)
  })

  it('re-emits logs of reverted blocks with removed: true', async () => {
    const { provider, sender, events } = createProvider()

    const contractAddress = await deployLogger(provider, sender)

    const subscriptionId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['logs', { address: contractAddress }],
    })) as string

    const snapshotId = (await provider.request({ method: 'qrl_snapshot' })) as string

    await triggerLogger(provider, sender, contractAddress)

    const live = events.filter((e) => e.subscription === subscriptionId)
    assert.lengthOf(live, 1)
    assert.isFalse((live[0].result as { removed: boolean }).removed)

    await provider.request({ method: 'qrl_revert', params: [snapshotId] })

    const afterRevert = events.filter((e) => e.subscription === subscriptionId)
    assert.lengthOf(afterRevert, 2)
    const removedLog = afterRevert[1].result as { removed: boolean; topics: string[] }
    assert.isTrue(removedLog.removed)
    assert.equal(removedLog.topics[0], LOG_TOPIC)
  })

  it('unsubscribe stops notifications and is single-use', async () => {
    const { provider, events } = createProvider()

    const subscriptionId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['newHeads'],
    })) as string

    await provider.request({ method: 'qrl_mine' })
    assert.lengthOf(
      events.filter((e) => e.subscription === subscriptionId),
      1,
    )

    const unsubscribed = (await provider.request({
      method: 'qrl_unsubscribe',
      params: [subscriptionId],
    })) as boolean
    assert.isTrue(unsubscribed)

    await provider.request({ method: 'qrl_mine' })
    assert.lengthOf(
      events.filter((e) => e.subscription === subscriptionId),
      1,
    )

    // A second unsubscribe of the same id reports false (unknown id).
    const again = (await provider.request({
      method: 'qrl_unsubscribe',
      params: [subscriptionId],
    })) as boolean
    assert.isFalse(again)
  })

  it('rejects unknown subscription types', async () => {
    const { provider } = createProvider()

    await expect(provider.request({ method: 'qrl_subscribe', params: ['uncles'] })).rejects.toThrow(
      /Unsupported qrl_subscribe type/,
    )
  })
})

describe('polling filter expiration', () => {
  it('expires an idle filter after five minutes of inactivity', async () => {
    const nowRef = { value: 1_000_000 }
    const { provider } = createProvider({ nowRef })

    const filterId = (await provider.request({
      method: 'qrl_newBlockFilter',
      params: [],
    })) as string

    // Just under the deadline the filter still answers.
    nowRef.value += FIVE_MINUTES_MS - 1
    await provider.request({ method: 'qrl_mine' })
    const changes = (await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })) as string[]
    assert.lengthOf(changes, 1)

    // The successful poll refreshed the deadline: another near-limit wait
    // still works.
    nowRef.value += FIVE_MINUTES_MS - 1
    await provider.request({
      method: 'qrl_getFilterChanges',
      params: [filterId],
    })

    // Crossing the deadline uninstalls the filter; polling it now reports
    // the go-qrl "filter not found" error.
    nowRef.value += FIVE_MINUTES_MS + 1
    await expect(
      provider.request({ method: 'qrl_getFilterChanges', params: [filterId] }),
    ).rejects.toThrow(/filter not found/)
  })

  it('expires log filters and uninstall reports false afterwards', async () => {
    const nowRef = { value: 5_000 }
    const { provider } = createProvider({ nowRef })

    const filterId = (await provider.request({
      method: 'qrl_newFilter',
      params: [{}],
    })) as string

    nowRef.value += FIVE_MINUTES_MS + 1
    await expect(
      provider.request({ method: 'qrl_getFilterLogs', params: [filterId] }),
    ).rejects.toThrow(/filter not found/)

    const uninstalled = (await provider.request({
      method: 'qrl_uninstallFilter',
      params: [filterId],
    })) as boolean
    assert.isFalse(uninstalled)
  })

  it('frees abandoned filters via the timer, without any further filter call', async () => {
    vi.useFakeTimers()
    try {
      // Default clock (Date.now) — fake timers drive both the clock and the
      // scheduled sweep.
      const { provider } = createProvider()

      await provider.request({ method: 'qrl_newBlockFilter', params: [] })
      await provider.request({ method: 'qrl_newPendingTransactionFilter', params: [] })
      assert.equal(provider.installedFilterCount(), 2)

      vi.advanceTimersByTime(FIVE_MINUTES_MS - 1)
      assert.equal(provider.installedFilterCount(), 2)

      vi.advanceTimersByTime(2)
      // No filter operation happened — the scheduled sweep alone released
      // the state.
      assert.equal(provider.installedFilterCount(), 0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not expire subscriptions: only polling filters carry deadlines', async () => {
    const nowRef = { value: 0 }
    const { provider, events } = createProvider({ nowRef })

    const subscriptionId = (await provider.request({
      method: 'qrl_subscribe',
      params: ['newHeads'],
    })) as string

    nowRef.value += 10 * FIVE_MINUTES_MS
    await provider.request({ method: 'qrl_mine' })

    assert.lengthOf(
      events.filter((e) => e.subscription === subscriptionId),
      1,
    )
  })
})
