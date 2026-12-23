import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';

import {
  BoardGraphError,
  VsdxError,
  applyBatch,
  assertOpaqueId,
  createBoard,
  importVsdxToBoard,
  nodeCenter,
  undoBatch,
  validateGraph,
  type Board,
  type BoardId,
  type BoardNode,
} from '../packages/runtime/src/index.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

function id(value: string): BoardId {
  return assertOpaqueId(value);
}

function makeNode(
  nodeId: string,
  x: number,
  y: number,
  options: Partial<Omit<BoardNode, 'id' | 'geometry'>> & {
    width?: number;
    height?: number;
    rotation?: number;
  } = {},
): BoardNode {
  return {
    id: id(nodeId),
    kind: options.kind ?? 'rectangle',
    geometry: {
      x,
      y,
      width: options.width ?? 100,
      height: options.height ?? 60,
      rotation: options.rotation ?? 0,
    },
    text: options.text ?? nodeId,
    locked: options.locked ?? false,
    layerIndex: options.layerIndex ?? 0,
    groupId: options.groupId ?? null,
  };
}

function buildSeededBoard(): Board {
  return createBoard({
    id: 'board-1',
    nodes: [
      makeNode('n1', 10, 20, { layerIndex: 0, text: 'Start' }),
      makeNode('n2', 200, 20, { layerIndex: 1, text: 'Process' }),
      makeNode('n3', 400, 20, { layerIndex: 2, text: 'End' }),
    ],
    edges: [
      {
        id: id('e1'),
        from: id('n1'),
        to: id('n2'),
        routing: 'straight',
        label: 'step-1',
        locked: false,
        layerIndex: 0,
        points: [
          { x: 60, y: 50 },
          { x: 250, y: 50 },
        ],
      },
      {
        id: id('e2'),
        from: id('n2'),
        to: id('n3'),
        routing: 'elbow',
        label: 'step-2',
        locked: false,
        layerIndex: 1,
        points: [
          { x: 250, y: 50 },
          { x: 350, y: 50 },
          { x: 350, y: 50 },
          { x: 450, y: 50 },
        ],
      },
    ],
  });
}

// Minimal CRC-32 + ZIP builder for real in-memory .vsdx fixtures.
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: readonly { name: string; data: string | Uint8Array; deflate?: boolean }[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const raw = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
    const crc = crc32(raw);

    const lfh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lfh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(lfh, 30).set(nameBytes);

    localParts.push(new Uint8Array(lfh), payload);

    const cdh = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cdh);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(cdh, 46).set(nameBytes);
    cdParts.push(new Uint8Array(cdh));

    offset += lfh.byteLength + payload.length;
  }

  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const all = [...localParts, ...cdParts, new Uint8Array(eocd)];
  const total = all.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of all) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildSampleVsdx(): Uint8Array {
  return buildZip([
    {
      name: '_rels/.rels',
      deflate: true,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/>
</Relationships>`,
    },
    {
      name: 'visio/document.xml',
      deflate: true,
      data: `<?xml version="1.0" encoding="UTF-8"?><VisioDocument/>`,
    },
    {
      name: 'visio/_rels/document.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>
  <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/>
</Relationships>`,
    },
    {
      name: 'visio/masters/masters.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Masters>
  <Master ID="1" NameU="Process"/>
  <Master ID="2" NameU="Decision"/>
  <Master ID="99" NameU="CustomVendorStencil"/>
</Masters>`,
    },
    {
      name: 'visio/pages/pages.xml',
      deflate: true,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Pages>
  <Page ID="10" Name="Overview">
    <PageSheet>
      <Cell N="PageWidth" V="11"/>
      <Cell N="PageHeight" V="8.5"/>
    </PageSheet>
    <Rel r:id="rId1"/>
  </Page>
  <Page ID="20" Name="Details">
    <PageSheet>
      <Cell N="PageWidth" V="11"/>
      <Cell N="PageHeight" V="8.5"/>
    </PageSheet>
    <Rel r:id="rId2"/>
  </Page>
</Pages>`,
    },
    {
      name: 'visio/pages/_rels/pages.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page2.xml"/>
</Relationships>`,
    },
    {
      name: 'visio/pages/page1.xml',
      deflate: true,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<PageContents>
  <Shapes>
    <Shape ID="1" NameU="StepA" Master="1">
      <Cell N="PinX" V="2"/><Cell N="PinY" V="6"/>
      <Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <Text>Approve</Text>
    </Shape>
    <Shape ID="2" NameU="Gate" Master="2">
      <Cell N="PinX" V="5"/><Cell N="PinY" V="6"/>
      <Cell N="Width" V="1.5"/><Cell N="Height" V="1.5"/>
      <Text>Valid?</Text>
    </Shape>
    <Shape ID="3" NameU="Conn1">
      <Cell N="BeginX" V="3"/><Cell N="BeginY" V="6"/>
      <Cell N="EndX" V="4.25"/><Cell N="EndY" V="6"/>
      <Text>yes</Text>
    </Shape>
    <Shape ID="4" NameU="DanglingConn">
      <Cell N="BeginX" V="5"/><Cell N="BeginY" V="5"/>
      <Cell N="EndX" V="7"/><Cell N="EndY" V="5"/>
    </Shape>
  </Shapes>
  <Connects>
    <Connect FromSheet="3" FromCell="BeginX" ToSheet="1"/>
    <Connect FromSheet="3" FromCell="EndX" ToSheet="2"/>
    <Connect FromSheet="4" FromCell="BeginX" ToSheet="2"/>
    <Connect FromSheet="4" FromCell="EndX" ToSheet="999"/>
  </Connects>
</PageContents>`,
    },
    {
      name: 'visio/pages/page2.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<PageContents>
  <Shapes>
    <Shape ID="1" NameU="MysteryWidget" Master="99">
      <Cell N="PinX" V="3"/><Cell N="PinY" V="5"/>
      <Cell N="Width" V="2"/><Cell N="Height" V="1"/>
      <Text>Custom shape</Text>
    </Shape>
  </Shapes>
</PageContents>`,
    },
  ]);
}

test('graph validates opaque IDs, uniqueness, and edge endpoints', () => {
  assert.throws(
    () => createBoard({ id: 'bad id with spaces' }),
    (err: unknown) => err instanceof BoardGraphError && err.code === 'INVALID_ID',
  );

  assert.throws(
    () =>
      createBoard({
        id: 'b-dup',
        nodes: [makeNode('dup-1', 0, 0), makeNode('dup-1', 100, 0)],
      }),
    (err: unknown) => err instanceof BoardGraphError && err.code === 'DUPLICATE_ID',
  );

  assert.throws(
    () =>
      createBoard({
        id: 'b-dangling',
        nodes: [makeNode('n1', 0, 0)],
        edges: [
          {
            id: id('e1'),
            from: id('n1'),
            to: id('missing-node'),
            routing: 'straight',
            locked: false,
            layerIndex: 0,
            points: [],
          },
        ],
      }),
    (err: unknown) => err instanceof BoardGraphError && err.code === 'DANGLING_EDGE',
  );

  assert.throws(
    () =>
      createBoard({
        id: 'b-self',
        nodes: [makeNode('n1', 0, 0)],
        edges: [
          {
            id: id('e1'),
            from: id('n1'),
            to: id('n1'),
            routing: 'straight',
            locked: false,
            layerIndex: 0,
            points: [],
          },
        ],
      }),
    (err: unknown) => err instanceof BoardGraphError && err.code === 'SELF_LOOP',
  );

  assert.throws(
    () =>
      createBoard({
        id: 'b-group-endpoint',
        nodes: [makeNode('n1', 0, 0)],
        groups: [
          { id: id('g1'), memberIds: [id('n1')], parentGroupId: null, locked: false, layerIndex: 0 },
        ],
        edges: [
          {
            id: id('e1'),
            from: id('n1'),
            to: id('g1'),
            routing: 'straight',
            locked: false,
            layerIndex: 0,
            points: [],
          },
        ],
      }),
    (err: unknown) => err instanceof BoardGraphError && err.code === 'INVALID_ENDPOINT',
  );
});

test('cyclic groups are explicitly rejected with zero partial creation', () => {
  // Direct self-cycle on validateGraph
  assert.throws(
    () =>
      createBoard({
        id: 'b-self-grp',
        groups: [
          { id: id('g1'), memberIds: [id('g1')], parentGroupId: null, locked: false, layerIndex: 0 },
        ],
      }),
    (err: unknown) => err instanceof BoardGraphError && err.code === 'GROUP_CYCLE',
  );

  // 2-node parentGroupId cycle on validateGraph
  assert.throws(
    () =>
      createBoard({
        id: 'b-two-cycle',
        groups: [
          { id: id('g1'), memberIds: [], parentGroupId: id('g2'), locked: false, layerIndex: 0 },
          { id: id('g2'), memberIds: [], parentGroupId: id('g1'), locked: false, layerIndex: 1 },
        ],
      }),
    (err: unknown) => err instanceof BoardGraphError && err.code === 'GROUP_CYCLE',
  );

  // 3-node cycle inside a batch after a valid addNode op -> ENTIRE batch rejected, nothing created
  const base = buildSeededBoard();
  const res = applyBatch(base, {
    batchId: 'batch-cycle',
    expectedVersion: base.version,
    ops: [
      { op: 'addNode', id: 'n-temp', kind: 'note', geometry: { x: 0, y: 0, width: 80, height: 80, rotation: 0 }, text: 'should not persist' },
      { op: 'group', id: 'gA', memberIds: ['n1'] },
      { op: 'group', id: 'gB', memberIds: ['gA'] },
      { op: 'group', id: 'gC', memberIds: ['gB'], parentGroupId: 'gA' },
    ],
  });

  assert.equal(res.status, 'rejected');
  assert.equal(res.applied, false);
  if (res.status === 'rejected') {
    assert.equal(res.code, 'GROUP_CYCLE');
    assert.equal(res.failedOpIndex, 3);
  }
  assert.equal(res.board.version, base.version);
  assert.equal(res.board.nodes.some((n) => n.id === 'n-temp'), false);
  assert.equal(res.board.groups.length, 0);
  assert.equal(res.board.appliedCommandIds.includes('batch-cycle'), false);
});

test('group move preserves connections, deduplicates members, and idempotent retry does not shift twice', () => {
  const base = buildSeededBoard();
  const grouped = applyBatch(base, {
    batchId: 'grp-1',
    expectedVersion: 0,
    ops: [
      { op: 'group', id: 'g-inner', memberIds: ['n1'] },
      { op: 'group', id: 'g-outer', memberIds: ['g-inner', 'n2'] },
    ],
  });
  assert.equal(grouped.status, 'applied');
  assert.equal(grouped.board.version, 1);

  // Move g-outer AND explicitly include n1 inside the same move op -> n1 must move only once (+30, +40)
  const moveBatch = {
    batchId: 'move-1',
    expectedVersion: 1,
    ops: [{ op: 'move' as const, ids: ['g-outer', 'n1'], dx: 30, dy: 40 }],
  };
  const moved = applyBatch(grouped.board, moveBatch);
  assert.equal(moved.status, 'applied');
  assert.equal(moved.board.version, 2);

  const n1After = moved.board.nodes.find((n) => n.id === 'n1')!;
  const n2After = moved.board.nodes.find((n) => n.id === 'n2')!;
  const n3After = moved.board.nodes.find((n) => n.id === 'n3')!;
  assert.equal(n1After.geometry.x, 40);
  assert.equal(n1After.geometry.y, 60);
  assert.equal(n2After.geometry.x, 230);
  assert.equal(n2After.geometry.y, 60);
  assert.equal(n3After.geometry.x, 400);
  assert.equal(n3After.geometry.y, 20);

  const e1After = moved.board.edges.find((e) => e.id === 'e1')!;
  assert.equal(e1After.from, 'n1');
  assert.equal(e1After.to, 'n2');
  assert.deepEqual(e1After.points[0], nodeCenter(n1After.geometry));
  assert.deepEqual(e1After.points[e1After.points.length - 1], nodeCenter(n2After.geometry));

  const e2After = moved.board.edges.find((e) => e.id === 'e2')!;
  assert.deepEqual(e2After.points[0], nodeCenter(n2After.geometry));
  assert.deepEqual(e2After.points[e2After.points.length - 1], nodeCenter(n3After.geometry));

  // Replay exact same command with original expectedVersion: 1 -> duplicate, NO second shift
  const replay = applyBatch(moved.board, moveBatch);
  assert.equal(replay.status, 'duplicate');
  assert.equal(replay.applied, false);
  assert.equal(replay.board.version, 2);
  assert.equal(replay.board.nodes.find((n) => n.id === 'n1')!.geometry.x, 40);

  // Different batchId with stale expectedVersion -> explicit VERSION_CONFLICT
  const conflict = applyBatch(moved.board, {
    batchId: 'move-stale',
    expectedVersion: 1,
    ops: [{ op: 'move', ids: ['n3'], dx: 10, dy: 0 }],
  });
  assert.equal(conflict.status, 'rejected');
  if (conflict.status === 'rejected') {
    assert.equal(conflict.code, 'VERSION_CONFLICT');
  }
  assert.equal(conflict.board.nodes.find((n) => n.id === 'n3')!.geometry.x, 400);

  // Undo moves group and edge endpoints back atomically
  assert.ok(moved.undoEntry);
  const undone = undoBatch(moved.board, moved.undoEntry, 2, { undoCommandId: 'undo-move-1' });
  assert.equal(undone.status, 'undone');
  assert.equal(undone.board.version, 3);
  assert.equal(undone.board.nodes.find((n) => n.id === 'n1')!.geometry.x, 10);
  assert.equal(undone.board.edges.find((e) => e.id === 'e1')!.points[0].x, 60);
});

test('delete and undo restore node and all incident edges identically', () => {
  const base = buildSeededBoard();
  const deleted = applyBatch(base, {
    batchId: 'del-n2',
    expectedVersion: 0,
    ops: [{ op: 'delete', ids: ['n2'] }],
  });
  assert.equal(deleted.status, 'applied');
  assert.equal(deleted.board.nodes.length, 2);
  assert.equal(deleted.board.edges.length, 0);
  validateGraph(deleted.board);

  // Version mismatch on undo is rejected
  const badUndo = undoBatch(deleted.board, deleted.undoEntry!, 99);
  assert.equal(badUndo.status, 'rejected');
  if (badUndo.status === 'rejected') {
    assert.equal(badUndo.code, 'VERSION_CONFLICT');
  }

  // Proper undo restores n2 AND both e1, e2 with original ids, labels, routing, and endpoints
  const restored = undoBatch(deleted.board, deleted.undoEntry!, 1, { undoCommandId: 'undo-del-n2' });
  assert.equal(restored.status, 'undone');
  assert.equal(restored.board.version, 2);
  assert.equal(restored.board.nodes.length, 3);
  assert.equal(restored.board.edges.length, 2);
  assert.deepEqual(restored.board.edges, base.edges);
  assert.ok(restored.board.nodes.some((n) => n.id === 'n2' && n.text === 'Process'));

  // Idempotent undo replay
  const undoAgain = undoBatch(restored.board, deleted.undoEntry!, 2, { undoCommandId: 'undo-del-n2' });
  assert.equal(undoAgain.status, 'duplicate');
  assert.equal(undoAgain.board.version, 2);

  // Replaying original delete batchId after undo does NOT delete again
  const replayDelete = applyBatch(restored.board, {
    batchId: 'del-n2',
    expectedVersion: 0,
    ops: [{ op: 'delete', ids: ['n2'] }],
  });
  assert.equal(replayDelete.status, 'duplicate');
  assert.equal(replayDelete.board.nodes.length, 3);
});

test('locking prevents group move/delete, reorder updates layer indices, and read-only rollback rejects writes', () => {
  const base = buildSeededBoard();
  const locked = applyBatch(base, {
    batchId: 'lock-n2',
    expectedVersion: 0,
    ops: [{ op: 'lock', ids: ['n2'] }],
  });
  assert.equal(locked.status, 'applied');

  const blockedMove = applyBatch(locked.board, {
    batchId: 'move-locked',
    expectedVersion: 1,
    ops: [{ op: 'move', ids: ['n1', 'n2'], dx: 50, dy: 50 }],
  });
  assert.equal(blockedMove.status, 'rejected');
  if (blockedMove.status === 'rejected') assert.equal(blockedMove.code, 'LOCKED');
  // Atomicity: n1 must NOT have moved either
  assert.equal(blockedMove.board.nodes.find((n) => n.id === 'n1')!.geometry.x, 10);

  const reordered = applyBatch(locked.board, {
    batchId: 'order-front',
    expectedVersion: 1,
    ops: [{ op: 'reorder', ids: ['n1'], to: 'front' }],
  });
  assert.equal(reordered.status, 'applied');
  assert.equal(reordered.board.nodes.find((n) => n.id === 'n1')!.layerIndex, 2);
  assert.equal(reordered.board.nodes.find((n) => n.id === 'n2')!.layerIndex, 0);

  // Rollback / view mode rejects write batches
  const readOnly = applyBatch(
    reordered.board,
    {
      batchId: 'write-in-view',
      expectedVersion: 2,
      ops: [{ op: 'unlock', ids: ['n2'] }],
    },
    { mode: 'view' },
  );
  assert.equal(readOnly.status, 'rejected');
  if (readOnly.status === 'rejected') assert.equal(readOnly.code, 'READ_ONLY');
});

test('VSDX import creates a new board, reports unknown shapes with page, preserves original bytes, and enforces safety limits', () => {
  const vsdxBytes = buildSampleVsdx();
  const snapshotBefore = vsdxBytes.slice();
  const hashBefore = createHash('sha256').update(vsdxBytes).digest('hex');

  const imported = importVsdxToBoard(vsdxBytes, { boardId: 'imported-board-1' });

  // Original VSDX bytes are strictly unmodified
  assert.deepEqual(vsdxBytes, snapshotBefore);
  assert.equal(createHash('sha256').update(vsdxBytes).digest('hex'), hashBefore);
  assert.equal(imported.source.sha256, hashBefore);
  assert.equal(imported.source.readOnly, true);
  assert.equal(imported.source.mutatesOriginal, false);
  assert.equal(imported.board.source?.readOnlyOriginal, true);

  // Pages and shapes imported into a valid new board
  assert.equal(imported.document.pages.length, 2);
  assert.equal(imported.board.nodes.length, 3);
  assert.equal(imported.board.edges.length, 1);
  assert.equal(imported.board.edges[0].label, 'yes');
  validateGraph(imported.board);

  // Known kinds recognized, unknown shape preserved as safe placeholder + loss with page name
  const kinds = imported.board.nodes.map((n) => n.kind);
  assert.ok(kinds.includes('rectangle'));
  assert.ok(kinds.includes('diamond'));
  assert.ok(kinds.includes('unknown'));

  const unknownLoss = imported.losses.find((l) => l.code === 'unknown-shape');
  assert.ok(unknownLoss);
  assert.equal(unknownLoss.page, 'Details');
  assert.equal(unknownLoss.pageId, '20');
  assert.equal(unknownLoss.masterName, 'CustomVendorStencil');

  // Dangling connector reported as loss instead of corrupting the graph
  const danglingLoss = imported.losses.find((l) => l.code === 'dangling-connector');
  assert.ok(danglingLoss);
  assert.equal(danglingLoss.page, 'Overview');
  assert.equal(danglingLoss.shapeId, '4');

  // Non-VSDX zip is rejected explicitly
  const plainZip = buildZip([{ name: 'hello.txt', data: 'not a drawing' }]);
  assert.throws(
    () => importVsdxToBoard(plainZip),
    (err: unknown) => err instanceof VsdxError && err.code === 'not-vsdx',
  );

  // Path traversal zip entry is rejected explicitly
  const traversalZip = buildZip([{ name: '../evil.xml', data: '<x/>' }]);
  assert.throws(
    () => importVsdxToBoard(traversalZip),
    (err: unknown) => err instanceof VsdxError && err.code === 'unsafe-path',
  );

  // Shape limit triggers truncation loss
  const truncated = importVsdxToBoard(vsdxBytes, { limits: { maxShapesPerPage: 1 } });
  assert.ok(truncated.losses.some((l) => l.code === 'shapes-truncated' && l.page === 'Overview'));
});

test('runtime modules stay strictly decoupled from Vue, DOM, and network', () => {
  for (const file of ['graph.ts', 'commands.ts', 'readVsdx.ts', 'index.ts']) {
    const src = readFileSync(resolve(root, 'packages/runtime/src', file), 'utf8');
    assert.equal(/\bfrom\s+['"]vue['"]/.test(src), false, `${file} must not import vue`);
    assert.equal(/\b(window|document\.querySelector|fetch\(|XMLHttpRequest)\b/.test(src), false, `${file} must not use browser/network globals`);
  }
});
