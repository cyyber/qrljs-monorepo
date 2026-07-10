import { keccak_256 } from '@noble/hashes/sha3.js'
import { qrl as utilQrl } from '@theqrl/util'
import { assert, describe, expect, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function createProvider(options: { allowUnlimitedContractSize?: boolean } = {}) {
  const sender = address(1)
  const provider = new qrl.QRLLocalProvider({
    accounts: [{ address: sender, balance: 10n ** 18n }],
    defaultContext: {
      chainId: 1337n,
      gasLimit: 100_000_000n,
      coinbase: address(9),
      noBaseFee: true,
    },
    allowUnlimitedContractSize: options.allowUnlimitedContractSize,
  })
  return { provider, sender }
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
        to: address(2).toString(),
        value: '0x1',
        gas: '0x5208',
        maxFeePerGas: '0x0',
        maxPriorityFeePerGas: '0x0',
      },
    ],
  })) as string
}

// Init code deploying runtime code of `size` zero bytes (above or below the
// 24576-byte deployed-code limit): PUSH3 size, PUSH0, PUSH0, CODECOPY-free
// RETURN of zeroed memory.
function oversizedDeployData(size: number): string {
  const init = [
    0x62,
    Math.floor(size / 65536) % 256,
    Math.floor(size / 256) % 256,
    size % 256,
    0x5f,
    0xf3,
  ]
  return `0x${init.map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

describe('QRLLocalProvider RPC compatibility surface', () => {
  it('serves constant net_/web3_/qrl_ status methods with go-qrl shapes', async () => {
    const { provider } = createProvider()

    assert.strictEqual(await provider.request({ method: 'net_version' }), '1337')
    assert.strictEqual(await provider.request({ method: 'net_listening' }), true)
    assert.strictEqual(await provider.request({ method: 'net_peerCount' }), '0x0')
    assert.strictEqual(
      await provider.request({ method: 'web3_clientVersion' }),
      'QRLLocalProvider/qrljs',
    )
    assert.strictEqual(await provider.request({ method: 'qrl_mining' }), false)
    assert.strictEqual(await provider.request({ method: 'qrl_syncing' }), false)
    assert.strictEqual(await provider.request({ method: 'qrl_coinbase' }), address(9).toString())
  })

  it('hashes web3_sha3 input with keccak-256 like go-qrl', async () => {
    const { provider } = createProvider()
    const input = '0x68656c6c6f20776f726c64' // "hello world"

    const result = await provider.request({ method: 'web3_sha3', params: [input] })

    const expected = `0x${Buffer.from(keccak_256(Buffer.from('hello world', 'utf8'))).toString(
      'hex',
    )}`
    assert.strictEqual(result, expected)
  })

  it('serves block transaction counts and transactions by index', async () => {
    const { provider, sender } = createProvider()
    const txHash = await sendTransfer(provider, sender)

    assert.strictEqual(
      await provider.request({
        method: 'qrl_getBlockTransactionCountByNumber',
        params: ['latest'],
      }),
      '0x1',
    )
    assert.strictEqual(
      await provider.request({
        method: 'qrl_getBlockTransactionCountByNumber',
        params: ['0x0'],
      }),
      '0x0',
    )

    const block = (await provider.request({
      method: 'qrl_getBlockByNumber',
      params: ['latest', false],
    })) as { hash: string }

    assert.strictEqual(
      await provider.request({
        method: 'qrl_getBlockTransactionCountByHash',
        params: [block.hash],
      }),
      '0x1',
    )

    const byNumber = (await provider.request({
      method: 'qrl_getTransactionByBlockNumberAndIndex',
      params: ['latest', '0x0'],
    })) as { hash: string; from: string }
    assert.strictEqual(byNumber.hash, txHash)
    assert.strictEqual(byNumber.from, sender.toString())

    const byHash = (await provider.request({
      method: 'qrl_getTransactionByBlockHashAndIndex',
      params: [block.hash, '0x0'],
    })) as { hash: string }
    assert.strictEqual(byHash.hash, txHash)

    assert.isNull(
      await provider.request({
        method: 'qrl_getTransactionByBlockNumberAndIndex',
        params: ['latest', '0x5'],
      }),
    )
  })

  it('enforces the deployed-code size limit by default', async () => {
    const { provider, sender } = createProvider()

    await expect(
      provider.request({
        method: 'qrl_sendTransaction',
        params: [
          {
            from: sender.toString(),
            data: oversizedDeployData(24_577),
            gas: '0x989680',
            maxFeePerGas: '0x0',
            maxPriorityFeePerGas: '0x0',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: -32000 })
  })

  it('deploys oversized code with allowUnlimitedContractSize', async () => {
    const { provider, sender } = createProvider({ allowUnlimitedContractSize: true })

    const txHash = (await provider.request({
      method: 'qrl_sendTransaction',
      params: [
        {
          from: sender.toString(),
          data: oversizedDeployData(24_577),
          gas: '0x989680',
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

    const code = (await provider.request({
      method: 'qrl_getCode',
      params: [receipt.contractAddress, 'latest'],
    })) as string
    assert.strictEqual((code.length - 2) / 2, 24_577)
  })
})
