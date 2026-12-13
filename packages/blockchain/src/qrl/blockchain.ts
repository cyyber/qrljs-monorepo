import { qrl as blockQrl } from '@theqrl/block'
import { bytesToHex, equalsBytes } from '@theqrl/util'

import { qrlBlockchainError } from './errors.ts'

/** The number of blocks before a block that BLOCKHASH answers for. */
export const QRL_BLOCK_HASH_WINDOW = 256

export interface QRLBlockchainOptions {
  /** The block the chain starts with. */
  genesisBlock: blockQrl.QRLBlock
  /** Whether a block is checked by the rules of go-qrl when it is put. It is, unless this is false. */
  validateBlocks?: boolean
}

export interface QRLPutBlockOptions {
  /** Whether the block becomes the head of the chain. It does, unless this is false. */
  setHead?: boolean
}

/**
 * The blocks of a QRL chain and its head, kept in memory, with the rules
 * go-qrl has for both: a block is taken only on a parent the chain has, and
 * the canonical chain is the head and the blocks before it.
 *
 * The blockchain runs no block. Whether the transactions of a block give the
 * result its header has is for the VM to say.
 */
export class QRLBlockchain {
  public readonly genesisBlock: blockQrl.QRLBlock

  private readonly validateBlocks: boolean
  /** The blocks of the chain and of its side chains, by their hash. */
  private readonly blocks = new Map<string, blockQrl.QRLBlock>()
  /** The hashes of the canonical chain, by the number of their block. */
  private readonly canonical = new Map<bigint, string>()
  private head: blockQrl.QRLBlock

  public constructor(options: QRLBlockchainOptions) {
    this.genesisBlock = options.genesisBlock
    this.validateBlocks = options.validateBlocks ?? true
    this.head = this.genesisBlock
    const hash = hashKey(this.genesisBlock.hash())
    this.blocks.set(hash, this.genesisBlock)
    this.canonical.set(this.genesisBlock.header.number, hash)
  }

  /** A blockchain with the same blocks and the same head, which is changed without this one. */
  public shallowCopy(): QRLBlockchain {
    const copy = new QRLBlockchain({
      genesisBlock: this.genesisBlock,
      validateBlocks: this.validateBlocks,
    })
    for (const [hash, block] of this.blocks) {
      copy.blocks.set(hash, block)
    }
    for (const [number, hash] of this.canonical) {
      copy.canonical.set(number, hash)
    }
    copy.head = this.head
    return copy
  }

  /** The block with a hash, or the block of the canonical chain with a number. */
  public async getBlock(blockId: Uint8Array | bigint | number): Promise<blockQrl.QRLBlock> {
    const hash =
      blockId instanceof Uint8Array ? hashKey(blockId) : this.canonical.get(BigInt(blockId))
    const block = hash === undefined ? undefined : this.blocks.get(hash)
    if (block === undefined) {
      throw qrlBlockchainError(
        'BLOCK_NOT_FOUND',
        `QRL blockchain has no block ${blockId instanceof Uint8Array ? bytesToHex(blockId) : blockId}`,
      )
    }
    return block
  }

  /** Whether the chain or one of its side chains has the block with a hash. */
  public async hasBlock(hash: Uint8Array): Promise<boolean> {
    return this.blocks.has(hashKey(hash))
  }

  /** The head of the canonical chain. */
  public async getCanonicalHeadBlock(): Promise<blockQrl.QRLBlock> {
    return this.head
  }

  public async getCanonicalHeadHeader(): Promise<blockQrl.QRLBlockHeader> {
    return this.head.header
  }

  /** The header of the block of the canonical chain with a number. */
  public async getCanonicalHeader(number: bigint): Promise<blockQrl.QRLBlockHeader> {
    return (await this.getBlock(number)).header
  }

  /** The hash of the block of the canonical chain with a number, or false if it has none. */
  public async safeNumberToHash(number: bigint): Promise<Uint8Array | false> {
    const hash = this.canonical.get(number)
    return hash === undefined ? false : this.blocks.get(hash)!.hash()
  }

  /**
   * The hashes BLOCKHASH answers with in a block with this header, by block
   * number: as in go-qrl, those of the blocks the header comes after, not
   * those of the canonical chain. The parent hash is taken from the header.
   */
  public async getAncestorHashes(
    header: blockQrl.QRLBlockHeader,
    count = QRL_BLOCK_HASH_WINDOW,
  ): Promise<Map<bigint, Uint8Array>> {
    const hashes = new Map<bigint, Uint8Array>()
    let hash = header.parentHash
    for (let number = header.number - 1n; number >= 0n && hashes.size < count; number--) {
      hashes.set(number, hash)
      const block = this.blocks.get(hashKey(hash))
      if (block === undefined) {
        break
      }
      hash = block.header.parentHash
    }
    return hashes
  }

  /**
   * Checks a header as go-qrl does: against its parent, which the chain or
   * one of its side chains must have.
   */
  public async validateHeader(header: blockQrl.QRLBlockHeader): Promise<void> {
    header.validate(this.parentOf(header).header)
  }

  /** Checks the header of a block against its parent, and its body against the header. */
  public async validateBlock(block: blockQrl.QRLBlock): Promise<void> {
    await this.validateHeader(block.header)
    await block.validateData()
  }

  /**
   * Takes a block as go-qrl does, without running it: the header is checked
   * against its parent and the body against the header, and the block becomes
   * the head of the chain. Its parent need not be the head before: the
   * canonical chain is then the one that leads to the block.
   *
   * A block the chain has is not checked again. On the canonical chain it is
   * left where it is, and on a side chain it becomes the head.
   */
  public async putBlock(block: blockQrl.QRLBlock, options: QRLPutBlockOptions = {}): Promise<void> {
    const hash = hashKey(block.hash())
    if (this.validateBlocks) {
      await this.validateHeader(block.header)
      if (block.size() > blockQrl.QRL_MAX_BLOCK_SIZE) {
        throw blockQrl.qrlBlockValidationError(
          'BLOCK_OVERSIZED',
          'QRL block is above the largest size',
        )
      }
    } else if (block.header.number !== this.parentOf(block.header).header.number + 1n) {
      // Without this the blocks could not be told apart by their number.
      throw blockQrl.qrlBlockValidationError(
        'INVALID_NUMBER',
        'QRL header number is not the one after that of its parent',
      )
    }

    const known = this.blocks.get(hash)
    if (known !== undefined) {
      if (this.canonical.get(known.header.number) !== hash) {
        this.setHead(known)
      }
      return
    }

    if (this.validateBlocks) {
      await block.validateData()
    }
    this.blocks.set(hash, block)
    if (options.setHead !== false) {
      this.setHead(block)
    }
  }

  /**
   * Takes blocks one after the other, each the child of the one before it,
   * as go-qrl takes a chain of blocks. The blocks before one that is refused
   * stay in the chain.
   */
  public async putBlocks(blocks: readonly blockQrl.QRLBlock[]): Promise<void> {
    for (let i = 1; i < blocks.length; i++) {
      const { header } = blocks[i]
      const previous = blocks[i - 1]
      if (
        header.number !== previous.header.number + 1n ||
        !equalsBytes(header.parentHash, previous.hash())
      ) {
        throw qrlBlockchainError(
          'NON_CONTIGUOUS_INSERT',
          `QRL blocks are not a chain: block ${i} does not come after block ${i - 1}`,
        )
      }
    }
    for (const block of blocks) {
      await this.putBlock(block)
    }
  }

  /**
   * Makes a block the chain has the head of the canonical chain, as go-qrl
   * does for the block its consensus client has chosen. The canonical chain
   * is then the block and those before it.
   */
  public async setCanonicalHead(hash: Uint8Array): Promise<void> {
    this.setHead(await this.getBlock(hash))
  }

  /**
   * Goes back to the block of the canonical chain with a number, as go-qrl
   * does when its head is set back: the blocks with a higher number are
   * dropped, those of the side chains too. Nothing is done for a number that
   * is not below that of the head.
   */
  public async resetCanonicalHead(number: bigint): Promise<void> {
    if (number >= this.head.header.number) {
      return
    }
    const head = await this.getBlock(number)
    for (const [hash, block] of this.blocks) {
      if (block.header.number > number) {
        this.blocks.delete(hash)
      }
    }
    for (let above = number + 1n; this.canonical.delete(above); above++) {
      // The canonical chain ends at the new head.
    }
    this.head = head
  }

  private parentOf(header: blockQrl.QRLBlockHeader): blockQrl.QRLBlock {
    const parent = this.blocks.get(hashKey(header.parentHash))
    if (parent === undefined) {
      throw blockQrl.qrlBlockValidationError(
        'UNKNOWN_ANCESTOR',
        'QRL header has a parent the chain does not have',
      )
    }
    return parent
  }

  // The canonical chain becomes the block and the blocks before it.
  private setHead(block: blockQrl.QRLBlock): void {
    const added: blockQrl.QRLBlock[] = []
    let cursor = block
    while (this.canonical.get(cursor.header.number) !== hashKey(cursor.hash())) {
      added.push(cursor)
      const parent = this.blocks.get(hashKey(cursor.header.parentHash))
      if (parent === undefined) {
        throw qrlBlockchainError(
          'INVALID_NEW_CHAIN',
          'QRL blockchain does not have all the blocks before the new head',
        )
      }
      cursor = parent
    }
    for (const member of added) {
      this.canonical.set(member.header.number, hashKey(member.hash()))
    }
    for (let above = block.header.number + 1n; this.canonical.delete(above); above++) {
      // The canonical chain ends at the new head.
    }
    this.head = block
  }
}

function hashKey(hash: Uint8Array): string {
  return bytesToHex(hash)
}
