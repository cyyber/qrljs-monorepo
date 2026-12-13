import { MerklePatriciaTrie } from '@theqrl/mpt'
import { RLP } from '@theqrl/rlp'
import { qrl as txQrl } from '@theqrl/tx'
import { concatBytes } from '@theqrl/util'

import { type Log } from './log.ts'
import { type Receipt } from './receipt.ts'
import { bigintToRLP, emptyRootHash } from './utils.ts'
import { type Withdrawal } from './withdrawal.ts'

import type { Input } from '@theqrl/rlp'

export async function genTransactionsRoot(
  transactions: readonly txQrl.DynamicFeeTransaction[],
): Promise<Uint8Array> {
  return genTrieRoot(transactions.map((tx) => tx.serialize()))
}

export async function genReceiptsRoot(receipts: readonly Receipt[]): Promise<Uint8Array> {
  return genTrieRoot(receipts.map(encodeReceiptForRoot))
}

export async function genWithdrawalsRoot(withdrawals: readonly Withdrawal[]): Promise<Uint8Array> {
  return genTrieRoot(withdrawals.map((withdrawal) => withdrawal.serialize()))
}

async function genTrieRoot(values: readonly Uint8Array[]): Promise<Uint8Array> {
  if (values.length === 0) {
    return emptyRootHash()
  }

  const trie = new MerklePatriciaTrie()
  for (const [index, value] of values.entries()) {
    await trie.put(RLP.encode(index), value)
  }
  return trie.root()
}

function encodeReceiptForRoot(receipt: Receipt): Uint8Array {
  return concatBytes(
    new Uint8Array([txQrl.DYNAMIC_FEE_TX_TYPE]),
    RLP.encode([
      receipt.status === 1 ? new Uint8Array([1]) : new Uint8Array(0),
      bigintToRLP(receipt.cumulativeGasUsed),
      receipt.logsBloom,
      receipt.logs.map(encodeLogForRoot),
    ] satisfies Input),
  )
}

function encodeLogForRoot(log: Log): Input {
  return [log.address.toBytes(), log.topics.map((topic) => new Uint8Array(topic)), log.data]
}
