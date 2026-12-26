# vaulter-board

Collaborative whiteboards and diagrams extension module for Vaulter Office (`vaulter/board`).

## Packages

- **`packages/board/` (`axiomasoft/vaulter-board`)**: Canonical Laravel 13 / Packman backend package (`Vaulter\Board\`) integrating with `vaulter-core`, `vaulter-drive`, `vaulter-documents`, and `vaulter-media`:
  - `VaulterBoardServiceProvider`, `BoardModule`, `BoardBindings` (Octane-safe `scoped()` bindings)
  - `BoardDocumentType` (`vaulter/board`, `RequiresCommandWrite`), `BoardFileHandler` (`.vboard`, `.vsdx`), `BoardRouteLabelSource`
  - PostgreSQL 18.7 / SQLite schema (`v_board_commands`, `v_board_projections`, `v_board_imports`, `v_board_comments`) with 100% indexed foreign keys
  - HTTP v1 API (`/api/vaulter-board/v1/*`) with pre/post-read ACL checks, 404 masking, strong `ETag` / `If-Match` / `X-Vaulter-If-Match`, SHA-256 payload-digest idempotency, RFC 9457 `application/problem+json` errors, VSDX import with Media blob pinning, SVG/JSON/Mermaid export, and anchored comments
- **`packages/runtime/` (`@vaulter/board-runtime`)**: Browser-safe pure TypeScript immutable graph engine, atomic 16-op command processor, multi-step undo/redo history, bounded `.vsdx` reader & writer (`fflate` + pure TS SHA-256/CRC-32), XSS-safe SVG exporter, and Mermaid flowchart importer/exporter.
- **`packages/vue/` (`@vaulter/board-vue`)**: Interactive Vue 3 SVG canvas (`VaulterBoard`) rendering all 19 shape kinds, arrowheads, curved/elbow edges, group outlines, drag/zoom/pan, alignment/distribution, multi-step undo/redo, safe static fallback (`vaulter/board-static`), typed HTTP client (`createBoardClient`, `BoardApiError`), and `./style.css`.
- **`contracts/`**:
  - `contracts/host/v1/module.json`: Strict `@vaulter/host` module manifest validated against `validateModuleManifest()`.
  - `contracts/v1/capabilities.json`: Extended operational metadata, `OP_CATALOG`, limits, and rollback contract.
  - `contracts/http-v1.yaml`: OpenAPI 3.1 HTTP v1 contract.

## Local Verification

```bash
# PHP Quality & Tests (SQLite & PostgreSQL 18.7)
composer validate --no-check-publish --no-check-version --strict --no-interaction
composer lint:check
composer analyse
composer refactor:check
composer test:types
composer test
php scripts/ci/migrate-pg.php && psql -v ON_ERROR_STOP=1 -f scripts/ci/unindexed-fks.sql

# Engineering rails & stop-cranes
python3 scripts/ci/engineering-rails.py --root . && python3 scripts/ci/engineering-rails.py --self-test

# Node / TypeScript / Vue
npm run build
npm run typecheck
npm run test:contract
npm test
```

## Rollback

Register only `vaulter/board-static` (`mode: 'view'`), set `vaulter-board.commands = false` to disable write batches, and preserve read access to original pinned `.vsdx` blobs in `vaulter-media`.
