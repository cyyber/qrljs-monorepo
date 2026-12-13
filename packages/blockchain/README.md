# QRL Blockchain

The blocks of a QRL chain and its head, kept in memory, with the rules a block is taken by: its header is checked against its parent, its body against its header, and the canonical chain is the head and the blocks before it.

The blockchain runs no block. Whether the transactions of a block give the result its header has is for `@theqrl/vm` to say.

## Usage

```ts
import { qrl } from '@theqrl/blockchain'

const blockchain = await qrl.createQRLBlockchain({
  genesis: { gasLimit: 10_000_000n },
})

const head = await blockchain.getCanonicalHeadBlock()
```

## Development

Run package tests with:

```sh
npm test --workspace @theqrl/blockchain
```

Run type checks with:

```sh
npm run tsc --workspace @theqrl/blockchain
```
