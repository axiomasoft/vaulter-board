import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const manifestPath = resolve(root, 'contracts/host/v1/module.json');
const capabilitiesPath = resolve(root, 'contracts/v1/capabilities.json');
const vueIndexPath = resolve(root, 'packages/vue/src/index.ts');
const rootPkgPath = resolve(root, 'package.json');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const capabilities = JSON.parse(readFileSync(capabilitiesPath, 'utf8'));
const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));

// 1. Validate strict @vaulter/host module manifest shape.
const ALLOWED_MANIFEST_KEYS = new Set([
  'id',
  'version',
  'hostProtocolMajor',
  'dependencies',
  'handlers',
  'capabilities',
  'title',
]);
for (const key of Object.keys(manifest)) {
  assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `Unknown host manifest key: ${key}`);
}
assert.equal(manifest.id, 'vaulter/board');
assert.match(manifest.version, /^\d+\.\d+\.\d+/);
assert.equal(manifest.hostProtocolMajor, 1);
assert.ok(Array.isArray(manifest.dependencies) && manifest.dependencies.length > 0);
assert.deepEqual(manifest.handlers, ['vaulter/board', 'vaulter/board-static']);
assert.ok(
  Array.isArray(manifest.capabilities) &&
    manifest.capabilities.length > 0 &&
    manifest.capabilities.every((c) => typeof c === 'string' && c.length > 0),
);
assert.equal(typeof manifest.title, 'string');

// Validate directly against sibling vaulter/packages/host/src/manifest.ts when present.
const hostValidatorPath = resolve(root, '../vaulter/packages/host/src/manifest.ts');
if (existsSync(hostValidatorPath)) {
  const { validateModuleManifest } = await import(hostValidatorPath);
  const result = validateModuleManifest(manifest);
  assert.equal(
    result.valid,
    true,
    `validateModuleManifest failed: ${JSON.stringify(result.errors)}`,
  );
}

// 2. Verify package.json exports ./manifest and ./host-manifest alias.
assert.equal(rootPkg.exports['./manifest'], './contracts/host/v1/module.json');
assert.equal(rootPkg.exports['./host-manifest'], './contracts/host/v1/module.json');
assert.equal(rootPkg.exports['./capabilities'], './contracts/v1/capabilities.json');

// 3. Verify extended capabilities contract & alignment with OP_CATALOG.
assert.equal(capabilities.schema, 'vaulter.board.capabilities/v1');
assert.equal(capabilities.contractMajor, 1);
assert.equal(capabilities.id, 'vaulter/board');
assert.equal(capabilities.viewerKey, 'vaulter/board');
assert.equal(capabilities.fallbackViewerKey, 'vaulter/board-static');
assert.deepEqual(capabilities.extensions, ['vboard', 'vsdx']);
assert.deepEqual(capabilities.modes, ['view', 'edit']);
assert.equal(capabilities.capabilities.staticPreview, true);
assert.equal(capabilities.capabilities.groupMoveAtomic, true);
assert.equal(capabilities.capabilities.idempotentCommands, true);
assert.equal(capabilities.capabilities.vsdxImportReadOnly, true);
assert.equal(capabilities.capabilities.mutatesOriginalVsdx, false);
assert.equal(capabilities.capabilities.disablingPreservesOriginal, true);
assert.equal(capabilities.capabilities.activeContent, false);
assert.equal(capabilities.capabilities.scripts, false);
assert.equal(capabilities.capabilities.network, false);
assert.equal(capabilities.capabilities.ipc, false);
assert.equal(capabilities.rollback.mode, 'static-copy');
assert.equal(capabilities.rollback.disableWriteCommands, true);
assert.equal(capabilities.rollback.preserveOriginal, true);

// 4. Public exports declared in packages/vue/src/index.ts.
const vueIndex = readFileSync(vueIndexPath, 'utf8');
for (const sym of capabilities.publicExports) {
  assert.ok(vueIndex.includes(sym), `public export missing from packages/vue/src/index.ts: ${sym}`);
}

// 5. Runtime separation from Vue/UI/network/Node-builtin modules (browser safety!).
for (const rel of [
  'packages/runtime/src/sha256.ts',
  'packages/runtime/src/graph.ts',
  'packages/runtime/src/commands.ts',
  'packages/runtime/src/readVsdx.ts',
  'packages/runtime/src/writeVsdx.ts',
  'packages/runtime/src/exportSvg.ts',
  'packages/runtime/src/mermaid.ts',
  'packages/runtime/src/index.ts',
]) {
  const src = readFileSync(resolve(root, rel), 'utf8');
  assert.equal(/from\s+['"](vue|axios|laravel|@tauri-apps|node:)/i.test(src), false, `forbidden import in ${rel}`);
  assert.equal(/\b(fetch\(|XMLHttpRequest|window\.|Buffer\.from)\b/.test(src), false, `forbidden global in ${rel}`);
}

// 6. Runtime loads cleanly in Node and OP_CATALOG matches capabilities.commands.
const runtime = await import(resolve(root, 'packages/runtime/src/index.ts'));
assert.equal(typeof runtime.createBoard, 'function');
assert.equal(typeof runtime.validateGraph, 'function');
assert.equal(typeof runtime.applyBatch, 'function');
assert.equal(typeof runtime.undoBatch, 'function');
assert.equal(typeof runtime.createHistory, 'function');
assert.equal(typeof runtime.undoFromHistory, 'function');
assert.equal(typeof runtime.redoFromHistory, 'function');
assert.equal(typeof runtime.readVsdx, 'function');
assert.equal(typeof runtime.writeVsdx, 'function');
assert.equal(typeof runtime.importVsdxToBoard, 'function');
assert.equal(typeof runtime.exportBoardToSvg, 'function');
assert.equal(typeof runtime.importMermaidToBoard, 'function');
assert.equal(typeof runtime.exportBoardToMermaid, 'function');

const catalogNames = runtime.OP_CATALOG.map((entry) => entry.name);
const capCommands = capabilities.commands.map((entry) => entry.id);
assert.deepEqual(capCommands, catalogNames, 'capabilities.commands must align 1:1 with OP_CATALOG');

console.log(`host-contract: OK (${manifest.id} v${manifest.version}, hostProtocolMajor=${manifest.hostProtocolMajor})`);
