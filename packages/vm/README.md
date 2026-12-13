# QRL VM

QRL virtual machine execution, receipt, and tracing primitives built on the QRL transaction, state-manager, and QRVM packages.

## Usage

```ts
import { qrl } from '@theqrl/vm'

const vm = new qrl.VM()
```

## Development

Run package tests with:

```sh
npm test --workspace @theqrl/vm
```

Run type checks with:

```sh
npm run tsc --workspace @theqrl/vm
```
