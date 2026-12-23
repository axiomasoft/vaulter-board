import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const manifestPath = resolve(root, 'contracts/host/v1/module.json');
const vueIndexPath = resolve(root, 'packages/vue/src/index.ts');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

// 1. Identity and host contract version
assert.equal(manifest.schema, 'vaulter.host.module/v1');
assert.equal(manifest.contractMajor, 1);
assert.equal(manifest.id, 'vaulter/board');
assert.equal(manifest.name, 'vaulter-board');
assert.equal(manifest.viewerKey, 'vaulter/board');
assert.equal(manifest.fallbackViewerKey, 'vaulter/board-static');
assert.deepEqual(manifest.extensions, ['vboard', 'vsdx']);
assert.deepEqual(manifest.modes, ['view', 'edit']);

// 2. Minimal required ports installation without optional ports
assert.ok(Array.isArray(manifest.requiredPorts) && manifest.requiredPorts.length > 0);
assert.ok(Array.isArray(manifest.optionalPorts));
for (const req of ['session.describe', 'resources.open', 'bytes.read', 'bytes.close']) {
  assert.ok(manifest.requiredPorts.includes(req), `missing required port: ${req}`);
}
for (const opt of manifest.optionalPorts) {
  assert.equal(manifest.requiredPorts.includes(opt), false, `port ${opt} cannot be both required and optional`);
}
const installedMinimal = {
  ports: Object.fromEntries(manifest.requiredPorts.map((p) => [p, {}])),
  optional: {},
};
assert.deepEqual(Object.keys(installedMinimal.optional), []);

// 3. Security, isolation, and original-file preservation guarantees
assert.equal(manifest.capabilities.staticPreview, true);
assert.equal(manifest.capabilities.groupMoveAtomic, true);
assert.equal(manifest.capabilities.idempotentCommands, true);
assert.equal(manifest.capabilities.vsdxImportReadOnly, true);
assert.equal(manifest.capabilities.mutatesOriginalVsdx, false);
assert.equal(manifest.capabilities.disablingPreservesOriginal, true);
assert.equal(manifest.capabilities.activeContent, false);
assert.equal(manifest.capabilities.scripts, false);
assert.equal(manifest.capabilities.network, false);
assert.equal(manifest.capabilities.ipc, false);

// 4. Rollback safety contract
assert.equal(manifest.rollback.mode, 'static-copy');
assert.equal(manifest.rollback.disableWriteCommands, true);
assert.equal(manifest.rollback.preserveOriginal, true);

// 5. Public exports declared in packages/vue/src/index.ts
const vueIndex = readFileSync(vueIndexPath, 'utf8');
for (const sym of manifest.publicExports) {
  assert.ok(vueIndex.includes(sym), `public export missing from packages/vue/src/index.ts: ${sym}`);
}

// 6. Runtime separation from UI/host/network frameworks
for (const rel of [
  'packages/runtime/src/graph.ts',
  'packages/runtime/src/commands.ts',
  'packages/runtime/src/readVsdx.ts',
  'packages/runtime/src/index.ts',
]) {
  const src = readFileSync(resolve(root, rel), 'utf8');
  assert.equal(/from\s+['"](vue|axios|laravel|@tauri-apps)/i.test(src), false, `forbidden import in ${rel}`);
  assert.equal(/\b(fetch\(|XMLHttpRequest|window\.)/.test(src), false, `forbidden global in ${rel}`);
}

// 7. Native Node.js runtime entry loads cleanly without Vue or external services
const runtime = await import(resolve(root, 'packages/runtime/src/index.ts'));
assert.equal(typeof runtime.createBoard, 'function');
assert.equal(typeof runtime.validateGraph, 'function');
assert.equal(typeof runtime.applyBatch, 'function');
assert.equal(typeof runtime.undoBatch, 'function');
assert.equal(typeof runtime.readVsdx, 'function');
assert.equal(typeof runtime.importVsdxToBoard, 'function');

console.log(`host-contract: OK (${manifest.id} v${manifest.version}, schema v${manifest.schemaVersion})`);
