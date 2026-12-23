# vaulter-board

Boards and diagrams extension module for Vaulter Office (`EX02`).

## Components

- `contracts/host/v1/module.json`: Host capability manifest (`vaulter.host.module/v1`, `contractMajor: 1`).
- `packages/runtime/src/graph.ts`: Pure immutable graph model (nodes, edges, groups, lock state, layer ordering, opaque IDs, cycle detection, geometry separation).
- `packages/runtime/src/commands.ts`: Atomic batch command processor with optimistic version checks, idempotent `batchId` deduplication, group-preserving moves, delete/undo restoring incident edges, and read-only rollback enforcement.
- `packages/runtime/src/readVsdx.ts`: Bounded read-only `.vsdx` archive parser and importer producing a new `Board` without modifying the original file, reporting unknown shapes and truncations as per-page losses.
- `packages/runtime/src/index.ts`: Public runtime entry point (zero Vue/DOM dependencies).
- `packages/vue/src/Board.vue`: Isolated Vue 3 SVG board viewer/shell with safe static fallback (`vaulter/board-static`).
- `packages/vue/src/index.ts`: Public Vue entry point exporting `VaulterBoard` and viewer keys.

## Checks

Zero external runtime dependencies are required; tests run natively on Node.js (`>=22.6`):

```bash
npm ci
npm test -- tests/graph.test.ts
node tests/consumer/host-contract.mjs
```

`vitest.config.ts` and `tsconfig.json` are included for host workspaces that run Vitest and `vue-tsc`.

## Rollback

Register only `vaulter/board-static` (`mode: 'view'`), disable write commands, and preserve access to the original `.vsdx` file.
