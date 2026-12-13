# QRL JS Monorepo

This repository contains the QRL-focused JavaScript execution stack adapted from the
upstream monorepo.

The active package surface is limited to the QRL local execution path and the small
generic helpers it still uses: RLP encoding, utility functions, local trie root
support, QRL transactions, blocks, the chain of blocks, state management, QRVM
execution, and the virtual machine execution layer.

Upstream packages that are not part of the QRL local execution path have
been removed from the workspace. Package names and internal imports use the QRL `@theqrl/*` scope.

## Active Packages

| Package | Purpose |
| ------- | ------- |
| [`@theqrl/block`](./packages/block) | QRL block, header, log, receipt, and root helpers. |
| [`@theqrl/blockchain`](./packages/blockchain) | QRL blockchain: the blocks of a chain, its head, and the rules a block is taken by. |
| [`@theqrl/mpt`](./packages/mpt) | Minimal deterministic trie-root helper used by QRL local execution. |
| [`@theqrl/qrvm`](./packages/qrvm) | QRVM bytecode interpreter and execution primitives. |
| [`@theqrl/rlp`](./packages/rlp) | RLP encoder/decoder retained as a generic serialization helper. |
| [`@theqrl/statemanager`](./packages/statemanager) | In-memory QRL account, storage, and genesis state manager. |
| [`@theqrl/tx`](./packages/tx) | QRL transaction construction, serialization, and signing helpers. |
| [`@theqrl/util`](./packages/util) | Generic byte helpers and QRL address utilities. |
| [`@theqrl/vm`](./packages/vm) | QRL virtual machine execution, receipts, and tracing primitives. |

## Getting Started

### Prerequisites

- Node.js v20 or newer
- npm v9 or newer
- Git

### Install

```sh
npm install
```

### Validate

Run all active workspace tests:

```sh
npm test --workspaces --if-present
```

Run the full local validation pass:

```sh
npm run build --workspaces --if-present
npm run tsc --workspaces --if-present
npm test --workspaces --if-present
npm run spellcheck
npm run lint:diff
```

## Package Relationships

```mermaid
graph TD
  rlp --> util
  util --> mpt
  util --> tx
  util --> block
  util --> statemanager
  util --> blockchain
  util --> qrvm
  util --> vm
  rlp --> mpt
  rlp --> tx
  rlp --> block
  rlp --> statemanager
  mpt --> block
  mpt --> statemanager
  tx --> block
  tx --> vm
  block --> blockchain
  statemanager --> blockchain
  statemanager --> qrvm
  statemanager --> vm
  qrvm --> vm
  block --> vm
```

## Upstream

The initial import source is recorded in [UPSTREAM_IMPORT.md](./UPSTREAM_IMPORT.md).
The QRL adaptation keeps only the local execution components needed by this fork.

## License

Most packages are [MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)
licensed. See package folders for package-specific license files.
