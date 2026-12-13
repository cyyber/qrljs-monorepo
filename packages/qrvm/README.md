# QRVM

In-memory QRL execution components: interpreter, stack, memory, gas accounting, messages, and execution results.

## Usage

```ts
import { qrl } from '@theqrl/qrvm'

const qrvm = new qrl.QRVM()
```

## Development

Run package tests with:

```sh
npm test --workspace @theqrl/qrvm
```

Run type checks with:

```sh
npm run tsc --workspace @theqrl/qrvm
```
