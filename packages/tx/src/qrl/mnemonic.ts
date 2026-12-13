import { qrlSigningError } from './signing.ts'
import { QRL_MNEMONIC_WORD_LIST } from './wordlist.ts'

let values: Map<string, number> | undefined

function valueOf(word: string): number {
  values ??= new Map(QRL_MNEMONIC_WORD_LIST.map((listed, value) => [listed, value]))
  const value = values.get(word)
  if (value === undefined) {
    throw qrlSigningError('INVALID_MNEMONIC', 'QRL mnemonic has a word that is not one of its list')
  }
  return value
}

/**
 * The words go-qrl writes bytes as: a word for each 12 bits, and a space
 * between two words. The bytes are a multiple of 3, which two words hold.
 */
export function qrlBytesToMnemonic(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.length % 3 !== 0) {
    throw qrlSigningError(
      'INVALID_MNEMONIC',
      'QRL mnemonic is made of bytes that are a multiple of 3',
    )
  }
  const words: string[] = []
  for (let at = 0; at < bytes.length; at += 3) {
    words.push(
      QRL_MNEMONIC_WORD_LIST[(bytes[at] << 4) | (bytes[at + 1] >> 4)],
      QRL_MNEMONIC_WORD_LIST[((bytes[at + 1] & 0x0f) << 8) | bytes[at + 2]],
    )
  }
  return words.join(' ')
}

/**
 * The bytes of a mnemonic, as go-qrl reads it: an even number of the words
 * of its list, as they are written there, with one space between two and
 * nothing before or after.
 */
export function qrlMnemonicToBytes(mnemonic: string): Uint8Array {
  if (typeof mnemonic !== 'string') {
    throw qrlSigningError('INVALID_MNEMONIC', 'QRL mnemonic is a string of words')
  }
  const words = mnemonic.split(' ')
  if (words.length % 2 !== 0) {
    throw qrlSigningError(
      'INVALID_MNEMONIC',
      `QRL mnemonic has ${words.length} words, which is not an even number`,
    )
  }
  const bytes = new Uint8Array((words.length / 2) * 3)
  try {
    for (let pair = 0; pair < words.length / 2; pair++) {
      const first = valueOf(words[2 * pair])
      const second = valueOf(words[2 * pair + 1])
      bytes[3 * pair] = first >> 4
      bytes[3 * pair + 1] = ((first & 0x0f) << 4) | (second >> 8)
      bytes[3 * pair + 2] = second & 0xff
    }
  } catch (error) {
    bytes.fill(0)
    throw error
  }
  return bytes
}
