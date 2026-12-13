# QRL Transactions

QRL dynamic-fee transaction construction, serialization, access-list handling, and signing.

## Usage

```ts
import { qrl } from '@theqrl/tx'

const tx = new qrl.QRLDynamicFeeTransaction({
  chainId: 1n,
  nonce: 0n,
  gasTipCap: 0n,
  gasFeeCap: 100n,
  gasLimit: 21000n,
})
```

As in go-qrl, a transaction that is made has a signature and a public key of the
lengths of ML-DSA-87, of zeros until it is signed, and so the hash go-qrl has
for it. One that is decoded with `fromSerialized` keeps the signature and the
public key it came with.

## Signing

A transaction is signed with the ML-DSA-87 keys of a wallet, and its sender is
the address of the public key it carries. Both are done as go-qrl does them.

```ts
// The wallet of a seed of 48 bytes.
const wallet = qrl.QRLMLDSA87Wallet.fromSeed(seed)
const signer = qrl.createQRLTxSigner(1n)

const signed = qrl.signQRLTx(tx, signer, wallet)
signer.sender(signed).equals(wallet.getAddress()) // true
```

`sender` throws a `QRLSigningError` for a transaction go-qrl refuses, with the
reason as its `code`: one of another chain, with extra parameters, with a
descriptor or a public key that is not one of ML-DSA-87, with a weak public
key, or with a signature that is not one of the key over the transaction.

## Development

Run package tests with:

```sh
npm test --workspace @theqrl/tx
```

Run type checks with:

```sh
npm run tsc --workspace @theqrl/tx
```
