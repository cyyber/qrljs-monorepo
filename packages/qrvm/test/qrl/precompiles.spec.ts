import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PrefixedHexString } from '@theqrl/util'
import { bytesToHex, hexToBytes, qrl as utilQrl } from '@theqrl/util'
import { assert, describe, it } from 'vitest'
import { qrl } from '../../src/index.ts'

interface PrecompileFixture {
  Input: string
  Expected: string
  Gas: number
  Name?: string
}

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')

function precompileAddress(id: number): utilQrl.Address {
  const bytes = new Uint8Array(64)
  bytes[63] = id
  return utilQrl.Address.fromBytes(bytes)
}

function fromHex(value: string): Uint8Array {
  return hexToBytes(`0x${value}` as PrefixedHexString)
}

function fixture(name: string): PrecompileFixture[] {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, `${name}.json`), 'utf8'))
}

function writeBytes(bytes: Uint8Array, offset = 0): number[] {
  return Array.from(bytes).flatMap((byte, index) => [
    0x60,
    byte,
    ...pushValue(offset + index),
    0x53,
  ])
}

function pushValue(value: number): number[] {
  if (value > 0xff) {
    throw new Error('test helper only supports one-byte immediates')
  }
  return value === 0 ? [0x5f] : [0x60, value]
}

function pushAddress(address: utilQrl.Address): number[] {
  return [0x9f, ...address.toBytes()]
}

function callPrecompileCode(
  target: utilQrl.Address,
  input: Uint8Array,
  outputSize: number,
  gasLimit = 0xffff,
): Uint8Array {
  const outputOffset = 0x80
  return new Uint8Array([
    ...writeBytes(input),
    ...pushValue(outputSize),
    ...pushValue(outputOffset),
    ...pushValue(input.length),
    0x5f,
    0x5f,
    ...pushAddress(target),
    0x61,
    (gasLimit >> 8) & 0xff,
    gasLimit & 0xff,
    0xf1,
    0x50,
    ...pushValue(outputSize),
    ...pushValue(outputOffset),
    0xf3,
  ])
}

describe('QRL precompiles', () => {
  it('routes SHA256 through address 0x02', async () => {
    const qrvm = new qrl.QRVM()
    const result = await qrvm.runCode({
      code: callPrecompileCode(precompileAddress(2), new TextEncoder().encode('abc'), 32),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(
      bytesToHex(result.returnValue),
      '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('routes SHA512 through address 0x08 and charges per 64-byte word', async () => {
    const address = precompileAddress(8)
    const qrvm = new qrl.QRVM()
    const result = await qrvm.runCode({
      code: callPrecompileCode(address, new TextEncoder().encode('abc'), 64, 72),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(
      bytesToHex(result.returnValue),
      '0xddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    )
    assert.strictEqual(
      bytesToHex(qrl.runPrecompile(address, new Uint8Array(0), 60n, 0n).returnValue),
      '0xcf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e',
    )

    for (const [size, gas] of [
      [0, 60n],
      [1, 72n],
      [64, 72n],
      [65, 84n],
      [128, 84n],
    ] as const) {
      const input = new Uint8Array(size)
      assert.strictEqual(qrl.precompileGas(address, input), gas)
      const outOfGas = qrl.runPrecompile(address, input, gas - 1n, 0n)
      assert.isDefined(outOfGas.exceptionError)
      assert.strictEqual(outOfGas.gasRemaining, 0n)
    }
  })

  it('routes identity/dataCopy through address 0x04', async () => {
    const qrvm = new qrl.QRVM()
    const input = fromHex('00112233445566778899aabbccddeeff')
    const result = await qrvm.runCode({
      code: callPrecompileCode(precompileAddress(4), input, input.length),
    })

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(bytesToHex(result.returnValue), bytesToHex(input))
  })

  it('matches go-qrl depositroot vectors at address 0x01', () => {
    for (const test of fixture('depositroot')) {
      const result = qrl.runPrecompile(
        precompileAddress(1),
        fromHex(test.Input),
        BigInt(test.Gas),
        0n,
      )
      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, BigInt(test.Gas))
      assert.strictEqual(bytesToHex(result.returnValue), `0x${test.Expected}`)
    }
  })

  it('pads short deposit data with zeros and ignores trailing bytes', () => {
    const address = precompileAddress(1)
    const input = fromHex(fixture('depositroot')[0].Input)
    const root = (data: Uint8Array) => qrl.runPrecompile(address, data, 18000n, 0n).returnValue
    const short = input.subarray(0, input.length - 1)
    assert.deepEqual(root(short), root(Uint8Array.from([...short, 0])))
    assert.deepEqual(root(input), root(Uint8Array.from([...input, 0x01])))
  })

  it('matches go-qrl ML-DSA-87 verify vectors at address 0x03', () => {
    const vectors = fixture('mldsa87_verify')
    assert.isTrue(vectors.some((test) => test.Expected !== ''))
    assert.isTrue(vectors.some((test) => test.Expected === ''))
    for (const test of vectors) {
      const result = qrl.runPrecompile(
        precompileAddress(3),
        fromHex(test.Input),
        BigInt(test.Gas),
        0n,
      )
      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, BigInt(test.Gas))
      assert.strictEqual(bytesToHex(result.returnValue), `0x${test.Expected}`)
    }
  })

  it('returns no output for a malformed ML-DSA-87 verify input', () => {
    const valid = fromHex(fixture('mldsa87_verify')[0].Input)
    const contextLengthOffset = 64 + 2592 + 4627
    const contextLength = valid[contextLengthOffset]
    assert.strictEqual(valid.length, contextLengthOffset + 1 + contextLength)

    const wrongContextLength = Uint8Array.from(valid)
    wrongContextLength[contextLengthOffset] = contextLength + 1

    for (const input of [
      new Uint8Array(0),
      // No context length byte.
      valid.subarray(0, contextLengthOffset),
      // The context is shorter than its length byte says.
      valid.subarray(0, valid.length - 1),
      // The context is longer than its length byte says.
      Uint8Array.from([...valid, 0]),
      wrongContextLength,
    ]) {
      const result = qrl.runPrecompile(precompileAddress(3), input, 125000n, 0n)
      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, 125000n)
      assert.strictEqual(result.returnValue.length, 0)
    }
  })

  it('matches go-qrl modexp vectors at address 0x05', () => {
    for (const test of fixture('modexp')) {
      const result = qrl.runPrecompile(
        precompileAddress(5),
        fromHex(test.Input),
        BigInt(test.Gas),
        0n,
      )
      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, BigInt(test.Gas))
      assert.strictEqual(bytesToHex(result.returnValue), `0x${test.Expected}`)
    }
  })

  it('lists the addresses of the precompiles', () => {
    const addresses = qrl.precompileAddresses()

    assert.deepEqual(
      addresses.map((address) => bytesToHex(address.toBytes())),
      [1, 2, 3, 4, 5, 6, 7, 8].map((id) => bytesToHex(precompileAddress(id).toBytes())),
    )
    assert.isTrue(addresses.every((address) => qrl.isPrecompile(address)))
    assert.isFalse(qrl.isPrecompile(precompileAddress(0)))
    assert.isFalse(qrl.isPrecompile(precompileAddress(9)))
  })

  it('reduces a zero exponent modulo one to zero as go-qrl does', () => {
    // 2^0 mod 1, which go-qrl answers with 0x00.
    const word = (value: number) => {
      const bytes = new Uint8Array(32)
      bytes[31] = value
      return bytes
    }
    const result = qrl.runPrecompile(
      precompileAddress(5),
      Uint8Array.from([...word(1), ...word(1), ...word(1), 2, 0, 1]),
      500n,
      0n,
    )

    assert.isUndefined(result.exceptionError)
    assert.strictEqual(result.gasUsed, 500n)
    assert.strictEqual(bytesToHex(result.returnValue), '0x00')
  })

  it('matches go-qrl SHAKE256 output and gas at address 0x06', () => {
    // From go-qrl: the output and the required gas of its shake256hash
    // precompile, which always returns 64 bytes.
    const cases = [
      {
        input: new Uint8Array(0),
        gas: 240n,
        output: `0x${'46b9dd2b0ba88d13233b3feb743eeb243fcd52ea62b81b82b50c27646ed5762f'}${'d75dc4ddd8c0f200cb05019d67b592f6fc821c49479ab48640292eacb3b7c4be'}`,
      },
      {
        input: new TextEncoder().encode('abc'),
        gas: 288n,
        output: `0x${'483366601360a8771c6863080cc4114d8db44530f8f1e1ee4f94ea37e78b5739'}${'d5a15bef186a5386c75744c0527e1faa9f8726e462a12a4feb06bd8801e751e4'}`,
      },
      {
        input: new Uint8Array(64).fill(0x5a),
        gas: 288n,
        output: `0x${'79d02c6d5e06e43409714273777b8d17a3a2496f5632c48ae12f711772fc9392'}${'139a3775eec18e11a18f77c467d951a33529f8c6adbd19efd00684f68c5318c4'}`,
      },
      {
        input: new Uint8Array(65).fill(0x5a),
        gas: 336n,
        output: `0x${'eee175769c5ae45e9b71265178eac91742318a2ca0efbc69e22f3d42532da1b1'}${'53c53884a089384931c222e779ebc13dd4c0be0119964f678c75a306e13e5dc9'}`,
      },
    ]

    for (const { input, gas, output } of cases) {
      const result = qrl.runPrecompile(precompileAddress(6), input, gas, 0n)
      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.gasUsed, gas)
      assert.strictEqual(bytesToHex(result.returnValue), output)

      const outOfGas = qrl.runPrecompile(precompileAddress(6), input, gas - 1n, 0n)
      assert.isDefined(outOfGas.exceptionError)
    }
    assert.isTrue(qrl.isPrecompile(precompileAddress(6)))
  })

  it('matches go-qrl XMSS verify vectors at address 0x07', () => {
    const vectors = fixture('xmss_verify')
    assert.isTrue(vectors.filter((test) => test.Expected !== '').length >= 20)
    assert.isTrue(vectors.filter((test) => test.Expected === '').length >= 10)
    for (const test of vectors) {
      const result = qrl.runPrecompile(
        precompileAddress(7),
        fromHex(test.Input),
        BigInt(test.Gas),
        0n,
      )
      assert.isUndefined(result.exceptionError, test.Name)
      assert.strictEqual(result.gasUsed, BigInt(test.Gas), test.Name)
      assert.strictEqual(bytesToHex(result.returnValue), `0x${test.Expected}`, test.Name)
    }
  })

  it('rejects an XMSS signature whose authentication path was altered', () => {
    const valid = fixture('xmss_verify').find(
      (test) => test.Name === 'xmss_verify_sha2_256_height4_index1',
    )
    assert.isDefined(valid)
    const input = fromHex(valid!.Input)
    const accepted = qrl.runPrecompile(precompileAddress(7), input, BigInt(valid!.Gas), 0n)
    assert.strictEqual(accepted.returnValue.length, 64)
    assert.strictEqual(accepted.returnValue[63], 1)

    // The authentication path is the last 4 * 32 bytes before the 67-byte key:
    // flip one bit in each of its nodes, and in the WOTS+ randomness R.
    const authPathEnd = input.length - 67
    const messageLength = new DataView(input.buffer, input.byteOffset).getUint32(0, false)
    for (const offset of [
      authPathEnd - 1,
      authPathEnd - 32 - 1,
      authPathEnd - 2 * 32 - 1,
      authPathEnd - 3 * 32 - 1,
      4 + messageLength + 4,
    ]) {
      const altered = Uint8Array.from(input)
      altered[offset] ^= 0x01
      const result = qrl.runPrecompile(precompileAddress(7), altered, BigInt(valid!.Gas), 0n)
      assert.isUndefined(result.exceptionError)
      assert.strictEqual(result.returnValue.length, 0, `offset ${offset}`)
    }
  })

  it('rejects a modexp length field above 1024 bytes', () => {
    // The cases of go-qrl's TestPrecompiledModExpLengthLimit.
    const word = (value: bigint) => {
      const bytes = new Uint8Array(32)
      new DataView(bytes.buffer).setBigUint64(24, value)
      return bytes
    }
    // A length of 2^64, which truncates to zero when read as a uint64.
    const overflow = new Uint8Array(32)
    overflow[23] = 1
    const run = (baseLen: Uint8Array, expLen: Uint8Array, modLen: Uint8Array) =>
      qrl.runPrecompile(
        precompileAddress(5),
        Uint8Array.from([...baseLen, ...expLen, ...modLen]),
        2n ** 64n - 1n,
        0n,
      )

    const atLimit = run(word(1024n), word(1024n), word(1024n))
    assert.isUndefined(atLimit.exceptionError)
    assert.strictEqual(atLimit.returnValue.length, 1024)

    for (const [name, result] of [
      ['base over the limit', run(word(1025n), word(0n), word(0n))],
      ['exponent over the limit', run(word(0n), word(1025n), word(0n))],
      ['modulus over the limit', run(word(0n), word(0n), word(1025n))],
      ['base overflows uint64', run(overflow, word(0n), word(0n))],
      ['exponent overflows uint64', run(word(0n), overflow, word(0n))],
      ['modulus overflows uint64', run(word(0n), word(0n), overflow)],
    ] as const) {
      assert.instanceOf(result.exceptionError, qrl.VMError, name)
      assert.strictEqual(result.gasRemaining, 0n, name)
      assert.strictEqual(result.returnValue.length, 0, name)
    }
  })

  it('fails precompile execution when supplied gas is too low', () => {
    const result = qrl.runPrecompile(precompileAddress(2), new Uint8Array(65), 71n, 0n)

    assert.isDefined(result.exceptionError)
    assert.strictEqual(result.gasRemaining, 0n)
  })
})
