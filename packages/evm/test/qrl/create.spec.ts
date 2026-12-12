import { keccak_512 } from '@noble/hashes/sha3.js'
import { qrl as stateQrl } from '@theqrl/statemanager'
import { bytesToHex, hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

function address(byte: number): utilQrl.QRLAddress {
  return utilQrl.QRLAddress.fromBytes(new Uint8Array(64).fill(byte))
}

function pushSmall(value: number): number[] {
  return value === 0 ? [0x5f] : [0x60, value]
}

function createCode(initCode: number[], value = 0, after: number[] = [0x00]): number[] {
  const prefix = [
    0x60,
    initCode.length,
    0x60,
    0x00,
    0x5f,
    0x39,
    0x60,
    initCode.length,
    0x5f,
    ...pushSmall(value),
    0xf0,
  ]
  prefix[3] = prefix.length + after.length
  return [...prefix, ...after, ...initCode]
}

function create2Code(
  initCode: number[],
  salt: number,
  value = 0,
  after: number[] = [0x00],
): number[] {
  const prefix = [
    0x60,
    initCode.length,
    0x60,
    0x00,
    0x5f,
    0x39,
    0x60,
    salt,
    0x60,
    initCode.length,
    0x5f,
    ...pushSmall(value),
    0xf5,
  ]
  prefix[3] = prefix.length + after.length
  return [...prefix, ...after, ...initCode]
}

describe('QRLEVM create opcodes', () => {
  it('executes CREATE and stores returned runtime code', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(1)
    const initCode = [0x60, 0x2a, 0x5f, 0x53, 0x60, 0x01, 0x5f, 0xf3]
    const expectedAddress = utilQrl.createQRLContractAddress(caller, 0n)
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array(createCode(initCode)),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.stack?.pop().toBytes64(), expectedAddress.toBytes())
    assert.deepEqual(await stateManager.getCode(expectedAddress), new Uint8Array([0x2a]))
    assert.strictEqual(await stateManager.getNonce(caller), 1n)
    assert.strictEqual(await stateManager.getNonce(expectedAddress), 1n)
  })

  it('transfers value on successful CREATE', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(2)
    const initCode = [0x60, 0x00, 0x60, 0x00, 0xf3]
    const expectedAddress = utilQrl.createQRLContractAddress(caller, 0n)
    await stateManager.setBalance(caller, 10n)
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array(createCode(initCode, 3)),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.stack?.pop().toBytes64(), expectedAddress.toBytes())
    assert.strictEqual(await stateManager.getBalance(caller), 7n)
    assert.strictEqual(await stateManager.getBalance(expectedAddress), 3n)
  })

  it('executes CREATE2 with a salt-derived address', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(3)
    const salt = new Uint8Array(64)
    salt[63] = 0x7b
    const initCode = [0x60, 0x2b, 0x5f, 0x53, 0x60, 0x01, 0x5f, 0xf3]
    const expectedAddress = utilQrl.createQRLContractAddress2(
      caller,
      salt,
      keccak_512(new Uint8Array(initCode)),
    )
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array(create2Code(initCode, 0x7b)),
    })

    assert.isUndefined(result.exceptionError)
    assert.deepEqual(result.stack?.pop().toBytes64(), expectedAddress.toBytes())
    assert.deepEqual(await stateManager.getCode(expectedAddress), new Uint8Array([0x2b]))
  })

  it('derives the CREATE2 address from the Keccak-512 init code hash as go-qrl does', async () => {
    // From go-qrl: crypto.CreateAddress2 for this creator, salt 0x2a and the
    // Keccak-512 hash of this init code.
    const caller = address(0x11)
    const initCode = [0x60, 0x00, 0x60, 0x00, 0xf3]
    const evm = new qrl.QRLEVM()

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array(create2Code(initCode, 0x2a)),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(
      utilQrl.QRLAddress.fromBytes(result.stack?.pop().toBytes64() ?? new Uint8Array()).toString(),
      'Qf7ab19f0701F56A0c9b3D7BCd8CA63F274392a2121948c2a9e1BBA01bbB9dbc389d4E21bBf0CE4d50526BC78922D4B62c91F6BD0Fa4742A1b8857bF01E1C12f8',
    )
  })

  it('exposes initcode revert data and keeps creator nonce incremented on failed CREATE', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(4)
    const initCode = [0x60, 0xaa, 0x5f, 0x53, 0x60, 0x01, 0x5f, 0xfd]
    const expectedAddress = utilQrl.createQRLContractAddress(caller, 0n)
    const evm = new qrl.QRLEVM({ stateManager })

    const result = await evm.runCode({
      to: caller,
      code: new Uint8Array(createCode(initCode, 0, [0x3d, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3])),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.returnValue[63], 1)
    assert.deepEqual(await stateManager.getCode(expectedAddress), new Uint8Array())
    assert.strictEqual(await stateManager.getNonce(caller), 1n)
    assert.strictEqual(await stateManager.getNonce(expectedAddress), 0n)
  })

  it('rejects CREATE in static execution', async () => {
    const evm = new qrl.QRLEVM()
    const result = await evm.runCode({
      isStatic: true,
      code: new Uint8Array(createCode([0x00])),
    })

    assert.instanceOf(result.exceptionError, qrl.QRLVMError)
  })

  it('charges child execution gas for CREATE and CREATE2', async () => {
    const stateManager = new stateQrl.QRLStateManager()
    const caller = address(6)
    const createInitCode = [0x60, 0x2a, 0x5f, 0x53, 0x60, 0x01, 0x5f, 0xf3]
    const create2InitCode = [0x60, 0x2b, 0x5f, 0x53, 0x60, 0x01, 0x5f, 0xf3]
    const evm = new qrl.QRLEVM({ stateManager })

    const created = await evm.runCode({
      to: caller,
      gasLimit: 100000n,
      code: new Uint8Array(createCode(createInitCode)),
    })
    const created2 = await evm.runCode({
      to: caller,
      gasLimit: 100000n,
      code: new Uint8Array(create2Code(create2InitCode, 0x7c)),
    })

    assert.isUndefined(created.exceptionError)
    assert.strictEqual(created.gasUsed, 32242n)
    assert.isUndefined(created2.exceptionError)
    assert.strictEqual(created2.gasUsed, 32257n)
  })

  it('charges for storing the created code as go-qrl does', async () => {
    // Init code that returns 32 or 512 zero bytes of runtime code, stored at
    // 200 gas a byte. The gas of each case is go-qrl's.
    const deploys32 = '6460206000f36000526005603b6000f060005260406000f3'
    const deploys512 = '656102006000f36000526006603a6000f060005260406000f3'
    const deploys32ByCreate2 = '6460206000f360005260006005603b6000f560005260406000f3'

    for (const [code, gasUsed] of [
      [deploys32, 38444n],
      [deploys512, 134465n],
      [deploys32ByCreate2, 38459n],
    ] as const) {
      const result = await new qrl.QRLEVM().runCode({
        to: address(11),
        gasLimit: 10_000_000n,
        code: hexToBytes(`0x${code}`),
      })

      assert.isUndefined(result.exceptionError, code)
      assert.strictEqual(result.gasUsed, gasUsed, code)
      assert.notStrictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), 0n, code)
    }

    // With 100000 gas the 512 bytes cannot be paid for: the creation fails
    // and takes all the gas it was given.
    const stateManager = new stateQrl.QRLStateManager()
    const creator = address(11)
    const created = utilQrl.createQRLContractAddress(creator, 0n)
    const result = await new qrl.QRLEVM({ stateManager }).runCode({
      to: creator,
      gasLimit: 100_000n,
      code: hexToBytes(`0x${deploys512}`),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.gasUsed, 98950n)
    assert.strictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), 0n)
    assert.strictEqual(await stateManager.getCodeSize(created), 0)
    assert.strictEqual(await stateManager.getNonce(created), 0n)
  })

  it('takes all the gas of a creation onto an existing contract as go-qrl does', async () => {
    // CREATE2 of empty init code with salt 0, twice: the second lands on the
    // contract the first created, and loses the gas forwarded to it.
    const stateManager = new stateQrl.QRLStateManager()
    const creator = address(12)
    const result = await new qrl.QRLEVM({ stateManager }).runCode({
      to: creator,
      gasLimit: 200_000n,
      code: hexToBytes('0x6000600060006000f5506000600060006000f560005260406000f3'),
    })

    // The gas go-qrl uses.
    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.gasUsed, 197891n)
    assert.strictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), 0n)
    assert.strictEqual(await stateManager.getNonce(creator), 2n)
  })

  it('takes all the gas of a creation that returns invalid code as go-qrl does', async () => {
    // Init code that returns one byte of 0xef, and init code that returns one
    // byte more than the code size limit. The gas of each case is go-qrl's.
    for (const [code, gasLimit, gasUsed] of [
      ['6960ef60005360016000f3600052600a60366000f060005260406000f3', 100_000n, 98950n],
      ['656160016000f36000526006603a6000f060005260406000f3', 200_000n, 197388n],
    ] as const) {
      const stateManager = new stateQrl.QRLStateManager()
      const creator = address(13)
      const result = await new qrl.QRLEVM({ stateManager }).runCode({
        to: creator,
        gasLimit,
        code: hexToBytes(`0x${code}`),
      })

      assert.isUndefined(result.exceptionError, code)
      assert.strictEqual(result.gasUsed, gasUsed, code)
      assert.strictEqual(qrl.QRLUint512.fromBytes(result.returnValue).toBigInt(), 0n, code)
      assert.strictEqual(
        await stateManager.getNonce(utilQrl.createQRLContractAddress(creator, 0n)),
        0n,
        code,
      )
    }
  })

  it('warms the address of the contract it creates as go-qrl does', async () => {
    const creator = address(10)
    const created = bytesToHex(utilQrl.createQRLContractAddress(creator, 0n).toBytes()).slice(2)

    // The gas of each case is go-qrl's.
    for (const [code, gasUsed] of [
      // CREATE of empty init code, then BALANCE of the address it pushed.
      ['600060006000f03160005260406000f3', 32124n],
      // The same with EXTCODESIZE, and with CREATE2 and BALANCE.
      ['600060006000f03b60005260406000f3', 32124n],
      ['6000600060006000f53160005260406000f3', 32127n],
      // CREATE of init code that reverts, then BALANCE of the address the
      // contract would have had: it is warm although nothing was created.
      [`6460006000fd6000526005603b6000f0509f${created}3160005260406000f3`, 32146n],
    ] as const) {
      const result = await new qrl.QRLEVM().runCode({
        to: creator,
        gasLimit: 10_000_000n,
        code: hexToBytes(`0x${code}`),
      })

      assert.isUndefined(result.exceptionError, code)
      assert.strictEqual(result.gasUsed, gasUsed, code)
    }
  })

  it('fails the frame on init code over the size limit as go-qrl does', async () => {
    // CREATE and CREATE2 of 49153 bytes of memory, one byte over the limit.
    for (const code of ['61c00160006000f0', '600061c00160006000f5']) {
      const result = await new qrl.QRLEVM().runCode({
        to: address(9),
        gasLimit: 10_000_000n,
        code: hexToBytes(`0x${code}60005260406000f3`),
      })

      assert.instanceOf(result.exceptionError, qrl.QRLVMError)
      assert.strictEqual(result.gasUsed, 10_000_000n)
      assert.strictEqual(result.returnValue.length, 0)
    }

    // CREATE of exactly 49152 bytes, which go-qrl runs for 37013 gas.
    const atLimit = await new qrl.QRLEVM().runCode({
      to: address(9),
      gasLimit: 10_000_000n,
      code: hexToBytes('0x61c00060006000f060005260406000f3'),
    })

    assert.isUndefined(atLimit.exceptionError)
    assert.strictEqual(atLimit.gasUsed, 37013n)
  })

  it('prices the CREATE2 init code hash at the Keccak-512 word gas as go-qrl does', async () => {
    // PUSH1 salt, PUSH size, PUSH1 offset, PUSH1 value, CREATE2, then return
    // the created address. The gas is what go-qrl's QRVM charges.
    const tenWords = '600061028060006000f560005260406000f3'
    const oneWord = '6000604060006000f560005260406000f3'

    for (const [code, gasUsed] of [
      [tenWords, 32194n],
      [oneWord, 32041n],
    ] as const) {
      const result = await new qrl.QRLEVM().runCode({
        to: address(8),
        gasLimit: 10_000_000n,
        code: hexToBytes(`0x${code}`),
      })

      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, gasUsed)
    }
  })
})
