# QRL State Manager

In-memory QRL account, storage, and genesis state management for local execution.

## Usage

```ts
import { qrl } from '@theqrl/statemanager'

const state = new qrl.StateManager()
```

## Development

Run package tests with:

```sh
npm test --workspace @theqrl/statemanager
```

Run type checks with:

```sh
npm run tsc --workspace @theqrl/statemanager
```
