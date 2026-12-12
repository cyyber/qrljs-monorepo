import { assert, describe, it } from 'vitest'

import { qrl } from '../../src/index.ts'

const WORD = 64
const ASCENDING = Uint8Array.from({ length: WORD }, (_, index) => index)

interface MCopyCase {
  name: string
  dst: bigint
  src: bigint
  length: bigint
  pre: Uint8Array
  want?: Uint8Array
  wantGas?: bigint
}

// The cases of go-qrl's TestOpMCopy (core/vm/instructions_test.go), which
// follow EIP-5656 rescaled to the 64-byte VM word: memory grows, and copy gas
// is charged, per 64 bytes. wantGas is the gas of the MCOPY alone: 3 and its
// dynamic gas.
// Memory here is always a whole number of words, so the one-byte memories of
// the go-qrl cases are padded to a word.
const CASES: MCopyCase[] = [
  {
    name: 'copies 64 bytes from offset 64 to offset 0',
    dst: 0n,
    src: 64n,
    length: 64n,
    pre: concat(new Uint8Array(WORD), ASCENDING),
    want: concat(ASCENDING, ASCENDING),
    wantGas: 6n,
  },
  {
    name: 'copies 64 bytes from offset 0 to offset 0',
    dst: 0n,
    src: 0n,
    length: 64n,
    pre: new Uint8Array(WORD).fill(1),
    want: new Uint8Array(WORD).fill(1),
    wantGas: 6n,
  },
  {
    name: 'copies 8 bytes from offset 1 to offset 0 (overlapping)',
    dst: 0n,
    src: 1n,
    length: 8n,
    pre: word([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    want: word([1, 2, 3, 4, 5, 6, 7, 8, 8]),
    wantGas: 6n,
  },
  {
    name: 'copies 8 bytes from offset 0 to offset 1 (overlapping)',
    dst: 1n,
    src: 0n,
    length: 8n,
    pre: word([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    want: word([0, 0, 1, 2, 3, 4, 5, 6, 7]),
    wantGas: 6n,
  },
  {
    name: 'copies zero bytes between out-of-bounds offsets',
    dst: 0xffffffffffffn,
    src: 0xffffffffffffn,
    length: 0n,
    pre: word([0x11]),
    want: word([0x11]),
    wantGas: 3n,
  },
  {
    name: 'copies zero bytes from the start of memory to an out-of-bounds offset',
    dst: 0xffffffffffffn,
    src: 0n,
    length: 0n,
    pre: word([0x11]),
    want: word([0x11]),
    wantGas: 3n,
  },
  {
    name: 'copies zero bytes from an out-of-bounds offset to the start of memory',
    dst: 0n,
    src: 0xffffffffffffn,
    length: 0n,
    pre: word([0x11]),
    want: word([0x11]),
    wantGas: 3n,
  },
  {
    name: 'fails to copy from an offset outside of the uint64 space',
    dst: 0n,
    src: 1n << 64n,
    length: 1n,
    pre: new Uint8Array(WORD),
  },
  {
    name: 'fails to copy to an offset outside of the uint64 space',
    dst: 1n << 64n,
    src: 0n,
    length: 1n,
    pre: new Uint8Array(WORD),
  },
  {
    name: 'fails to copy a length outside of the uint64 space',
    dst: 0n,
    src: 0n,
    length: 1n << 64n,
    pre: new Uint8Array(WORD),
  },
  {
    name: 'copies nothing to an offset outside of the uint64 space',
    dst: 1n << 64n,
    src: 0n,
    length: 0n,
    pre: new Uint8Array(0),
    want: new Uint8Array(0),
    wantGas: 3n,
  },
  {
    name: 'expands two words for a source in the second word',
    dst: 0x10n,
    src: 0x40n,
    length: 1n,
    pre: new Uint8Array(0),
    want: new Uint8Array(2 * WORD),
    wantGas: 12n,
  },
  {
    name: 'expands one word when it holds both ranges',
    dst: 0x10n,
    src: 0x20n,
    length: 1n,
    pre: new Uint8Array(0),
    want: new Uint8Array(WORD),
    wantGas: 9n,
  },
  {
    name: 'expands and copies two words for 65 bytes',
    dst: 0n,
    src: 0n,
    length: 65n,
    pre: new Uint8Array(0),
    want: new Uint8Array(2 * WORD),
    wantGas: 15n,
  },
]

describe('QRL MCOPY', () => {
  for (const testCase of CASES) {
    it(testCase.name, async () => {
      const evm = new qrl.QRLEVM()
      const setup = [...storeMemory(testCase.pre), ...pushArgs(testCase)]
      // MSIZE PUSH0 RETURN: return the whole memory.
      const returnMemory = [0x59, 0x5f, 0xf3]
      const result = await evm.runCode({
        code: Uint8Array.from([...setup, 0x5e, ...returnMemory]),
      })

      if (testCase.want === undefined) {
        assert.instanceOf(result.exceptionError, qrl.QRLVMError)
        return
      }

      // The same program with three POPs (2 gas each) in place of the MCOPY.
      const baseline = await evm.runCode({
        code: Uint8Array.from([...setup, 0x50, 0x50, 0x50, ...returnMemory]),
      })

      assert.isUndefined(result.exceptionError)
      assert.isUndefined(baseline.exceptionError)
      assert.deepEqual(result.returnValue, testCase.want)
      assert.strictEqual(result.gasUsed - baseline.gasUsed + 6n, testCase.wantGas)
    })
  }

  it('runs out of gas when the copy gas exceeds the limit', async () => {
    const evm = new qrl.QRLEVM()
    const result = await evm.runCode({
      gasLimit: 20n,
      // PUSH1 0x41 PUSH0 PUSH0 MCOPY: 5 + 2 + 2 + 3 gas, then 12 dynamic gas.
      code: new Uint8Array([0x60, 0x41, 0x5f, 0x5f, 0x5e, 0x00]),
    })

    assert.instanceOf(result.exceptionError, qrl.QRLVMError)
    assert.strictEqual(result.gasUsed, 20n)
  })
})

function word(prefix: number[]): Uint8Array {
  const out = new Uint8Array(WORD)
  out.set(prefix)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

// PUSH64 <word> PUSH2 <offset> MSTORE for every word of the memory.
function storeMemory(memory: Uint8Array): number[] {
  const code: number[] = []
  for (let offset = 0; offset < memory.length; offset += WORD) {
    code.push(0x9f, ...memory.subarray(offset, offset + WORD))
    code.push(0x61, offset >> 8, offset & 0xff, 0x52)
  }
  return code
}

// PUSH9 length, PUSH9 src, PUSH9 dst: the operands in the order MCOPY pops them.
function pushArgs(testCase: MCopyCase): number[] {
  return [testCase.length, testCase.src, testCase.dst].flatMap((value) => [
    0x68,
    ...Array.from({ length: 9 }, (_, index) => Number((value >> BigInt(8 * (8 - index))) & 0xffn)),
  ])
}
