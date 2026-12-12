import { QRLJSErrorWithoutCode } from './errors.ts'

export * from './errors.ts'

export type Input = string | number | bigint | Uint8Array | Array<Input> | null | undefined

export type NestedUint8Array = Array<Uint8Array | NestedUint8Array>

export interface Decoded {
  data: Uint8Array | NestedUint8Array
  remainder: Uint8Array
}

/**
 * Parse integers. Check if there is no leading zeros
 * @param v The value to parse
 */
function decodeLength(v: Uint8Array): number {
  if (v[0] === 0) {
    throw QRLJSErrorWithoutCode('invalid RLP: extra zeros')
  }
  return parseHexByte(bytesToHex(v))
}

function encodeLength(len: number, offset: number): Uint8Array {
  if (len < 56) {
    return Uint8Array.from([len + offset])
  }
  const hexLength = numberToHex(len)
  const lLength = hexLength.length / 2
  const firstByte = numberToHex(offset + 55 + lLength)
  return Uint8Array.from(hexToBytes(firstByte + hexLength))
}

/** Throws if an item that ends at `end` reaches past `limit`, the end of what holds it. */
function checkBounds(end: number, limit: number) {
  if (end > limit) {
    throw QRLJSErrorWithoutCode('invalid RLP (safeSlice): end slice of Uint8Array out-of-bounds')
  }
}

/**
 * Slices a Uint8Array, throws if the slice goes past `limit`: the end of the
 * Uint8Array, or of the list the slice is taken from.
 * E.g. `safeSlice(hexToBytes('aa'), 1, 2, 1)` will throw.
 * @param input
 * @param start
 * @param end
 * @param limit
 */
function safeSlice(input: Uint8Array, start: number, end: number, limit: number) {
  checkBounds(end, limit)
  return input.slice(start, end)
}

/** Decode an input with RLP */
function _decode(input: Uint8Array): Decoded {
  // The lists being read are kept on a stack of their own and not one call
  // deep each, so that the call stack does not bound how deep they nest:
  // go-qrl reads lists nested to any depth. `items` is the innermost list
  // being read and `end` where it ends in the input, `outer` holds the lists
  // around it. Outside any list `end` is the end of the input.
  const outer: { items: NestedUint8Array; end: number }[] = []
  let items: NestedUint8Array | undefined
  let end = input.length
  let offset = 0

  for (;;) {
    const firstByte = input[offset]

    if (firstByte <= 0xbf) {
      let data: Uint8Array
      if (firstByte <= 0x7f) {
        // a single byte whose value is in the [0x00, 0x7f] range, that byte is its own RLP encoding.
        data = input.slice(offset, offset + 1)
        offset += 1
      } else if (firstByte <= 0xb7) {
        // string is 0-55 bytes long. A single byte with value 0x80 plus the length of the string followed by the string
        // The range of the first byte is [0x80, 0xb7]
        const length = firstByte - 0x7f
        data = safeSlice(input, offset + 1, offset + length, end)

        if (length === 2 && data[0] < 0x80) {
          throw QRLJSErrorWithoutCode(
            'invalid RLP encoding: invalid prefix, single byte < 0x80 are not prefixed',
          )
        }
        offset += length
      } else {
        // string is greater than 55 bytes long. A single byte with the value (0xb7 plus the length of the length),
        // followed by the length, followed by the string
        const lLength = firstByte - 0xb6
        if (end - offset - 1 < lLength) {
          throw QRLJSErrorWithoutCode('invalid RLP: not enough bytes for string length')
        }
        const length = decodeLength(safeSlice(input, offset + 1, offset + lLength, end))
        if (length <= 55) {
          throw QRLJSErrorWithoutCode('invalid RLP: expected string length to be greater than 55')
        }
        data = safeSlice(input, offset + lLength, offset + lLength + length, end)
        offset += lLength + length
      }

      if (items === undefined) {
        return { data, remainder: input.subarray(offset) }
      }
      items.push(data)
    } else {
      // A list: `start` and `stop` are where its items start and end.
      let start: number
      let stop: number
      if (firstByte <= 0xf7) {
        // a list between 0-55 bytes long
        const length = firstByte - 0xbf
        start = offset + 1
        stop = offset + length
        checkBounds(stop, end)
      } else {
        // a list over 55 bytes long
        const lLength = firstByte - 0xf6
        const length = decodeLength(safeSlice(input, offset + 1, offset + lLength, end))
        if (length < 56) {
          throw QRLJSErrorWithoutCode('invalid RLP: encoded list too short')
        }
        start = offset + lLength
        stop = start + length
        if (stop > end) {
          throw QRLJSErrorWithoutCode('invalid RLP: total length is larger than the data')
        }
      }

      if (items !== undefined) {
        outer.push({ items, end })
      }
      items = []
      end = stop
      offset = start
    }

    // A list that ends here is complete and goes into the list around it.
    while (items !== undefined && offset === end) {
      const parent = outer.pop()
      if (parent === undefined) {
        return { data: items, remainder: input.subarray(offset) }
      }
      parent.items.push(items)
      items = parent.items
      end = parent.end
    }
  }
}

const cachedHexes = Array.from({ length: 256 }, (_v, i) => i.toString(16).padStart(2, '0'))
function bytesToHex(uint8a: Uint8Array): string {
  // Pre-caching chars with `cachedHexes` speeds this up 6x
  let hex = ''
  for (let i = 0; i < uint8a.length; i++) {
    hex += cachedHexes[uint8a[i]]
  }
  return hex
}

function parseHexByte(hexByte: string): number {
  const byte = Number.parseInt(hexByte, 16)
  if (Number.isNaN(byte)) throw QRLJSErrorWithoutCode('Invalid byte sequence')
  return byte
}

// Borrowed from @noble/curves to avoid dependency
// Original code here - https://github.com/paulmillr/noble-curves/blob/d0a8d2134c5737d9d0aa81be13581cd416ebdeb4/src/abstract/utils.ts#L63-L91
const asciis = { _0: 48, _9: 57, _A: 65, _F: 70, _a: 97, _f: 102 } as const
function asciiToBase16(char: number): number | undefined {
  if (char >= asciis._0 && char <= asciis._9) return char - asciis._0
  if (char >= asciis._A && char <= asciis._F) return char - (asciis._A - 10)
  if (char >= asciis._a && char <= asciis._f) return char - (asciis._a - 10)
  return
}

/**
 * @example hexToBytes('0xcafe0123') // Uint8Array.from([0xca, 0xfe, 0x01, 0x23])
 */
export function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== 'string') throw QRLJSErrorWithoutCode('hex string expected, got ' + typeof hex)
  if (hex.slice(0, 2) === '0x') hex = hex.slice(2)
  const hl = hex.length
  const al = hl / 2
  if (hl % 2)
    throw QRLJSErrorWithoutCode('padded hex string expected, got unpadded hex of length ' + hl)
  const array = new Uint8Array(al)
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    const n1 = asciiToBase16(hex.charCodeAt(hi))
    const n2 = asciiToBase16(hex.charCodeAt(hi + 1))
    if (n1 === undefined || n2 === undefined) {
      const char = hex[hi] + hex[hi + 1]
      throw QRLJSErrorWithoutCode(
        'hex string expected, got non-hex character "' + char + '" at index ' + hi,
      )
    }
    array[ai] = n1 * 16 + n2
  }
  return array
}

/** Concatenates two Uint8Arrays into one. */
function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  if (arrays.length === 1) return arrays[0]
  const length = arrays.reduce((a, arr) => a + arr.length, 0)
  const result = new Uint8Array(length)
  for (let i = 0, pad = 0; i < arrays.length; i++) {
    const arr = arrays[i]
    result.set(arr, pad)
    pad += arr.length
  }
  return result
}

// Global symbols in both browsers and Node.js since v11
// See https://github.com/microsoft/TypeScript/issues/31535
declare const TextEncoder: any

function utf8ToBytes(utf: string): Uint8Array {
  return new TextEncoder().encode(utf)
}

/** Transform an integer into its hexadecimal value */
function numberToHex(integer: number | bigint): string {
  if (integer < 0) {
    throw QRLJSErrorWithoutCode('Invalid integer as argument, must be unsigned!')
  }
  const hex = integer.toString(16)
  return hex.length % 2 ? `0${hex}` : hex
}

/** Pad a string to be even */
function padToEven(a: string): string {
  return a.length % 2 ? `0${a}` : a
}

/** Check if a string is prefixed by 0x */
function isHexString(str: string): boolean {
  return str.length >= 2 && str[0] === '0' && str[1] === 'x'
}

/** Removes 0x from a given String */
function stripHexPrefix(str: string): string {
  if (typeof str !== 'string') {
    return str
  }
  return isHexString(str) ? str.slice(2) : str
}

/** Transform anything into a Uint8Array */
function toBytes(v: Input): Uint8Array {
  if (v instanceof Uint8Array) {
    return v
  }
  if (typeof v === 'string') {
    if (isHexString(v)) {
      return hexToBytes(padToEven(stripHexPrefix(v)))
    }
    return utf8ToBytes(v)
  }
  if (typeof v === 'number' || typeof v === 'bigint') {
    if (!v) {
      return Uint8Array.from([])
    }
    return hexToBytes(numberToHex(v))
  }
  if (v === null || v === undefined) {
    return Uint8Array.from([])
  }
  throw QRLJSErrorWithoutCode('toBytes: received unsupported type ' + typeof v)
}

/**
 * RLP encoding for nested byte arrays and scalar byte inputs.
 * This function takes in data, converts it to Uint8Array if not,
 * and adds a length for recursion.
 * @param input Will be converted to Uint8Array
 * @returns Uint8Array of encoded data
 **/
export function encode(input: Input): Uint8Array {
  if (!Array.isArray(input)) {
    const inputBuf = toBytes(input)
    if (inputBuf.length === 1 && inputBuf[0] < 128) {
      return inputBuf
    }
    return concatBytes(encodeLength(inputBuf.length, 128), inputBuf)
  }

  // The lists being encoded are kept on a stack of their own and not one call
  // deep each, and the output is written in one go once the length of every
  // list is known, so that the call stack bounds neither how deep the lists
  // nest nor how many items they hold: go-qrl encodes lists of any depth and
  // length. `parts` is what the output is made of, in order: the bytes of a
  // string, or for a list its place in `lengths`, the lengths of the lists.
  const parts: (Uint8Array | number)[] = []
  const lengths: number[] = []
  const outer: OpenList[] = []
  // The lists being encoded, to tell a list that contains itself: it has no end.
  const open = new Set<Input[]>([input])
  let list = openList(input, parts, lengths)
  let outputLength: number

  for (;;) {
    if (list.next < list.items.length) {
      const item = list.items[list.next++]
      if (Array.isArray(item)) {
        if (open.has(item)) {
          throw QRLJSErrorWithoutCode('encode: received a list that contains itself')
        }
        open.add(item)
        outer.push(list)
        list = openList(item, parts, lengths)
      } else {
        const bytes = toBytes(item)
        parts.push(bytes)
        list.length +=
          bytes.length === 1 && bytes[0] < 128 ? 1 : headerLength(bytes.length) + bytes.length
      }
      continue
    }

    lengths[list.place] = list.length
    const length = headerLength(list.length) + list.length
    const parent = outer.pop()
    if (parent === undefined) {
      outputLength = length
      break
    }
    open.delete(list.items)
    parent.length += length
    list = parent
  }

  const output = new Uint8Array(outputLength)
  let offset = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (typeof part === 'number') {
      offset = writeHeader(output, offset, lengths[part], 192)
    } else if (part.length === 1 && part[0] < 128) {
      output[offset++] = part[0]
    } else {
      offset = writeHeader(output, offset, part.length, 128)
      output.set(part, offset)
      offset += part.length
    }
  }
  return output
}

/** A list being encoded. */
interface OpenList {
  items: Input[]
  /** The item to take next. */
  next: number
  /** The place of the list in the lengths of the lists. */
  place: number
  /** The length of the items taken so far, encoded. */
  length: number
}

function openList(items: Input[], parts: (Uint8Array | number)[], lengths: number[]): OpenList {
  const place = lengths.length
  lengths.push(0)
  parts.push(place)
  return { items, next: 0, place, length: 0 }
}

/** The number of bytes in the header of a string or a list of `length` bytes. */
function headerLength(length: number): number {
  if (length < 56) {
    return 1
  }
  let size = 2
  for (let rest = Math.floor(length / 256); rest > 0; rest = Math.floor(rest / 256)) {
    size++
  }
  return size
}

/**
 * Writes the header of a string or a list of `length` bytes at `offset`.
 * @returns where the header ends
 */
function writeHeader(output: Uint8Array, offset: number, length: number, base: number): number {
  if (length < 56) {
    output[offset] = base + length
    return offset + 1
  }
  const end = offset + headerLength(length)
  output[offset] = base + 54 + end - offset
  for (let at = end - 1, rest = length; at > offset; at--) {
    output[at] = rest % 256
    rest = Math.floor(rest / 256)
  }
  return end
}

/**
 * RLP decoding for nested byte arrays and scalar byte inputs.
 * @param input Will be converted to Uint8Array
 * @param stream Is the input a stream (false by default)
 * @returns decoded Array of Uint8Arrays containing the original message
 **/
export function decode(input: Input, stream?: false): Uint8Array | NestedUint8Array
export function decode(input: Input, stream?: true): Decoded
export function decode(input: Input, stream = false): Uint8Array | NestedUint8Array | Decoded {
  const inputBytes = toBytes(input)
  // An input without bytes holds no value: go-qrl gives an error for it.
  if (inputBytes.length === 0) {
    throw QRLJSErrorWithoutCode('invalid RLP: empty input')
  }
  const decoded = _decode(inputBytes)

  if (stream) {
    return {
      data: decoded.data,
      remainder: decoded.remainder.slice(),
    }
  }
  if (decoded.remainder.length !== 0) {
    throw QRLJSErrorWithoutCode('invalid RLP: remainder must be zero')
  }

  return decoded.data
}

export const utils = {
  bytesToHex,
  concatBytes,
  hexToBytes,
  utf8ToBytes,
}

export const RLP = { encode, decode }
