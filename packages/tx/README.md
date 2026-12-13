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
// The seed of a wallet: 48 bytes, or the 51 go-qrl keeps for an account,
// a descriptor and the seed after it.
const signed = tx.sign(seed)

const signer = qrl.createQRLTxSigner(1n)
signer.sender(signed) // the address of the wallet of the seed
```

`sign` gives a new transaction, signed for the chain the transaction names, and
leaves the one it is called on as it was. A wallet can be given in place of a
seed, which saves making its keys again for each transaction:

```ts
const wallet = qrl.QRLMLDSA87Wallet.fromSeed(seed)

const signed = tx.sign(wallet)
signer.sender(signed).equals(wallet.getAddress()) // true
```

A new wallet is generated of a random seed, as go-qrl generates one. Its seed
is the only way back to its keys, so it has to be kept:

```ts
const wallet = qrl.QRLMLDSA87Wallet.generate()

// The descriptor and the seed after it, 51 bytes: what go-qrl keeps for an
// account, and what `tx.sign` and `fromExtendedSeed` take.
const extendedSeed = wallet.getExtendedSeed()
```

The same seed can be kept as a mnemonic, the 34 words the wallets of QRL
write it in, and the wallet made of them again:

```ts
const mnemonic = wallet.getMnemonic()

const same = qrl.QRLMLDSA87Wallet.fromMnemonic(mnemonic)
same.getAddress().equals(wallet.getAddress()) // true
```

The words are read as go-qrl's wallets read them: in lower case, as they are in
`QRL_MNEMONIC_WORD_LIST`, with one space between two. They are the seed itself,
not a phrase that keys are derived of: there is no passphrase and no derivation
path, and one mnemonic is one wallet.

As in go-qrl, two signatures of one transaction differ, unless a deterministic
one is asked for. A signature that was made elsewhere is put on a transaction
with `withAuthValues`:

```ts
tx.sign(seed, { deterministic: true }) // the same signature each time

tx.withAuthValues(signer, { signature, publicKey, descriptor, extraParams })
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
