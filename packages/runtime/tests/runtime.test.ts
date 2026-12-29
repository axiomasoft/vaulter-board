import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BOARD_NODE_KINDS,
  BoardGraphError,
  VsdxError,
  applyBatch,
  assertOpaqueId,
  crc32,
  createBoard,
  createHistory,
  exportBoardToMermaid,
  exportBoardToSvg,
  importMermaidToBoard,
  importVsdxToBoard,
  recordUndoEntry,
  redoFromHistory,
  resolveGroupMembers,
  sha256Hex,
  summarizeBoardOutline,
  undoBatch,
  undoFromHistory,
  validateGraph,
  writeVsdx,
  type Board,
  type BoardId,
  type BoardNode,
} from '../src/index.ts';

function id(value: string): BoardId {
  return assertOpaqueId(value);
}

function makeNode(nodeId: string, x: number, y: number, extra: Partial<BoardNode> = {}): BoardNode {
  return {
    id: id(nodeId),
    kind: extra.kind ?? 'rectangle',
    geometry: extra.geometry ?? { x, y, width: 100, height: 60, rotation: 0 },
    text: extra.text ?? nodeId,
    locked: extra.locked ?? false,
    layerIndex: extra.layerIndex ?? 0,
    groupId: extra.groupId ?? null,
    ...(extra.style ? { style: extra.style } : {}),
    ...(extra.meta ? { meta: extra.meta } : {}),
  };
}

function buildCustomZip(
  entries: readonly { name: string; data: string | Uint8Array; deflate?: boolean; badCrc?: boolean; fakeUncompressed?: number }[],
  trailingBytes?: Uint8Array,
): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const raw = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
    const checksum = entry.badCrc ? (crc32(raw) ^ 0x12345678) >>> 0 : crc32(raw);
    const uncompressed = entry.fakeUncompressed ?? raw.length;

    const lfh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lfh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, uncompressed, true);
    lv.setUint16(26, nameBytes.length, true);
    new Uint8Array(lfh, 30).set(nameBytes);
    localParts.push(new Uint8Array(lfh), payload);

    const cdh = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cdh);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, uncompressed, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(cdh, 46).set(nameBytes);
    cdParts.push(new Uint8Array(cdh));
    offset += lfh.byteLength + payload.length;
  }

  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const all = [...localParts, ...cdParts, new Uint8Array(eocd), ...(trailingBytes ? [trailingBytes] : [])];
  const total = all.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of all) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

describe('sha256Hex parity', () => {
  it('matches node:crypto SHA-256 bit-for-bit across boundary lengths', () => {
    for (const len of [0, 1, 55, 56, 63, 64, 65, 128, 1024]) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = (i * 31 + 7) & 0xff;
      const expected = createHash('sha256').update(bytes).digest('hex');
      expect(sha256Hex(bytes)).toBe(expected);
    }
  });
});

describe('graph invariants, cloning, and O(N+G) group expansion', () => {
  it('enforces bidirectional group membership invariant', () => {
    expect(() =>
      createBoard({
        id: 'b-asym-1',
        nodes: [makeNode('n1', 0, 0, { groupId: null })],
        groups: [{ id: id('g1'), memberIds: [id('n1')], parentGroupId: null, locked: false, layerIndex: 0 }],
      }),
    ).toThrow(BoardGraphError);

    expect(() =>
      createBoard({
        id: 'b-asym-2',
        nodes: [makeNode('n1', 0, 0, { groupId: id('g1') })],
        groups: [{ id: id('g1'), memberIds: [], parentGroupId: null, locked: false, layerIndex: 0 }],
      }),
    ).toThrow(BoardGraphError);
  });

  it('deep-clones node.meta and rejects invalid enums, non-finite layerIndex, and unsafe styles', () => {
    const meta = { owner: 'alice', count: 1 };
    const board = createBoard({
      id: 'b-meta',
      nodes: [makeNode('n1', 0, 0, { meta })],
    });
    meta.owner = 'mutated';
    expect(board.nodes[0].meta?.owner).toBe('alice');

    expect(() =>
      createBoard({
        id: 'b-bad-layer',
        nodes: [makeNode('n1', 0, 0, { layerIndex: Number.NaN })],
      }),
    ).toThrow(BoardGraphError);

    expect(() =>
      createBoard({
        id: 'b-bad-style',
        nodes: [makeNode('n1', 0, 0, { style: { fill: 'url(javascript:alert(1))' } })],
      }),
    ).toThrow(BoardGraphError);

    expect(() =>
      createBoard({
        id: 'b-bad-kind',
        nodes: [makeNode('n1', 0, 0, { kind: 'evil' as unknown as BoardNode['kind'] })],
      }),
    ).toThrow(BoardGraphError);
  });

  it('expands large nested groups cleanly in linear time', () => {
    const nodes: BoardNode[] = [];
    const memberIds: BoardId[] = [];
    for (let i = 0; i < 400; i++) {
      const nid = id(`n-${i}`);
      nodes.push(makeNode(`n-${i}`, i * 10, 0, { groupId: id('g-leaf'), layerIndex: i }));
      memberIds.push(nid);
    }
    const board = createBoard({
      id: 'b-perf',
      nodes,
      groups: [
        { id: id('g-root'), memberIds: [id('g-leaf')], parentGroupId: null, locked: false, layerIndex: 0 },
        { id: id('g-leaf'), memberIds, parentGroupId: id('g-root'), locked: false, layerIndex: 1 },
      ],
    });
    const expanded = resolveGroupMembers(board, id('g-root'));
    expect(expanded.nodeIds.size).toBe(400);
    expect(expanded.groupIds.size).toBe(2);
  });
});

describe('locking, regrouping, extended ops, and multi-step undo/redo', () => {
  it('enforces locks across addNode(groupId), connect, group, ungroup(ancestorLocked), and reorder', () => {
    let board: Board = createBoard({
      id: 'b-locks',
      nodes: [
        makeNode('n1', 0, 0, { layerIndex: 0 }),
        makeNode('n2', 200, 0, { layerIndex: 1 }),
        makeNode('n3', 400, 0, { layerIndex: 2 }),
      ],
    });

    const gRes = applyBatch(board, {
      batchId: 'setup-groups',
      expectedVersion: 0,
      ops: [
        { op: 'group', id: 'g-inner', memberIds: ['n1'] },
        { op: 'group', id: 'g-outer', memberIds: ['g-inner'] },
        { op: 'lock', ids: ['g-outer'] },
      ],
    });
    expect(gRes.status).toBe('applied');
    board = gRes.board;

    // Unlock inner only while outer stays locked -> ancestorLocked must still block ungroup!
    const unlockInner = applyBatch(board, {
      batchId: 'unlock-inner',
      expectedVersion: board.version,
      ops: [{ op: 'unlock', ids: ['g-inner'] }],
    });
    expect(unlockInner.status).toBe('applied');
    board = unlockInner.board;

    const badUngroup = applyBatch(board, {
      batchId: 'ungroup-under-locked-parent',
      expectedVersion: board.version,
      ops: [{ op: 'ungroup', groupIds: ['g-inner'] }],
    });
    expect(badUngroup.status).toBe('rejected');
    if (badUngroup.status === 'rejected') expect(badUngroup.code).toBe('LOCKED');

    const badAddIntoLocked = applyBatch(board, {
      batchId: 'add-into-locked',
      expectedVersion: board.version,
      ops: [{ op: 'addNode', id: 'n4', kind: 'note', geometry: { x: 0, y: 0, width: 50, height: 50, rotation: 0 }, groupId: 'g-outer' }],
    });
    expect(badAddIntoLocked.status).toBe('rejected');
    if (badAddIntoLocked.status === 'rejected') expect(badAddIntoLocked.code).toBe('LOCKED');

    const badConnectLocked = applyBatch(board, {
      batchId: 'connect-locked',
      expectedVersion: board.version,
      ops: [{ op: 'connect', from: 'n1', to: 'n2' }],
    });
    expect(badConnectLocked.status).toBe('rejected');
    if (badConnectLocked.status === 'rejected') expect(badConnectLocked.code).toBe('LOCKED');

    const badGroupLocked = applyBatch(board, {
      batchId: 'group-locked',
      expectedVersion: board.version,
      ops: [{ op: 'group', id: 'g-steal', memberIds: ['n1', 'n2'] }],
    });
    expect(badGroupLocked.status).toBe('rejected');
    if (badGroupLocked.status === 'rejected') expect(badGroupLocked.code).toBe('LOCKED');

    const badReorderLocked = applyBatch(board, {
      batchId: 'reorder-locked',
      expectedVersion: board.version,
      ops: [{ op: 'reorder', ids: ['n1'], to: 'front' }],
    });
    expect(badReorderLocked.status).toBe('rejected');
    if (badReorderLocked.status === 'rejected') expect(badReorderLocked.code).toBe('LOCKED');
  });

  it('cleanly detaches members from old group when regrouping', () => {
    const base = createBoard({
      id: 'b-regroup',
      nodes: [makeNode('n1', 0, 0), makeNode('n2', 120, 0), makeNode('n3', 240, 0)],
    });
    const r1 = applyBatch(base, {
      batchId: 'g1',
      expectedVersion: 0,
      ops: [{ op: 'group', id: 'g-old', memberIds: ['n1', 'n2'] }],
    });
    expect(r1.status).toBe('applied');

    const r2 = applyBatch(r1.board, {
      batchId: 'g2',
      expectedVersion: 1,
      ops: [{ op: 'group', id: 'g-new', memberIds: ['n2', 'n3'] }],
    });
    expect(r2.status).toBe('applied');
    validateGraph(r2.board);
    expect(r2.board.groups.find((g) => g.id === 'g-old')?.memberIds).toEqual(['n1']);
    expect(r2.board.groups.find((g) => g.id === 'g-new')?.memberIds).toEqual(['n2', 'n3']);
    expect(r2.board.nodes.find((n) => n.id === 'n2')?.groupId).toBe('g-new');
  });

  it('supports extended ops: updateNode, resizeNode, rotateNode, alignNodes, distributeNodes, updateEdge', () => {
    let board = createBoard({
      id: 'b-ext',
      nodes: [
        makeNode('n1', 0, 10, { layerIndex: 0 }),
        makeNode('n2', 40, 80, { layerIndex: 1 }),
        makeNode('n3', 300, 30, { layerIndex: 2 }),
      ],
    });

    const res = applyBatch(board, {
      batchId: 'ext-1',
      expectedVersion: 0,
      ops: [
        { op: 'updateNode', id: 'n1', text: 'Updated', kind: 'diamond', style: { fill: '#eef2ff' }, meta: { tag: 'v1' } },
        { op: 'resizeNode', id: 'n2', width: 120, height: 80 },
        { op: 'rotateNode', id: 'n3', rotation: 405 },
        { op: 'connect', id: 'e1', from: 'n1', to: 'n2', routing: 'straight', endHead: 'arrow' },
        { op: 'updateEdge', id: 'e1', label: 'curved-flow', routing: 'curved', startHead: 'circle', endHead: 'triangle' },
        { op: 'alignNodes', ids: ['n1', 'n2', 'n3'], alignment: 'top' },
        { op: 'distributeNodes', ids: ['n1', 'n2', 'n3'], axis: 'horizontal' },
      ],
    });
    expect(res.status).toBe('applied');
    board = res.board;
    validateGraph(board);

    const n1 = board.nodes.find((n) => n.id === 'n1')!;
    const n2 = board.nodes.find((n) => n.id === 'n2')!;
    const n3 = board.nodes.find((n) => n.id === 'n3')!;
    const e1 = board.edges.find((e) => e.id === 'e1')!;
    expect(n1.text).toBe('Updated');
    expect(n1.kind).toBe('diamond');
    expect(n1.style?.fill).toBe('#eef2ff');
    expect(n2.geometry.width).toBe(120);
    expect(n3.geometry.rotation).toBe(45);
    expect(n1.geometry.y).toBe(10);
    expect(n2.geometry.y).toBe(10);
    expect(n3.geometry.y).toBe(10);
    expect(n2.geometry.x).toBe(140);
    expect(e1.routing).toBe('curved');
    expect(e1.label).toBe('curved-flow');
    expect(e1.startHead).toBe('circle');
    expect(e1.endHead).toBe('triangle');
  });

  it('supports true multi-step undo and redo without version conflicts and wraps undo validation errors', () => {
    let board = createBoard({ id: 'b-undo', nodes: [makeNode('n1', 0, 0)] });
    let history = createHistory(50);

    const b1 = applyBatch(board, { batchId: 'm1', expectedVersion: 0, ops: [{ op: 'move', ids: ['n1'], dx: 10, dy: 0 }] });
    expect(b1.status).toBe('applied');
    board = b1.board;
    history = recordUndoEntry(history, b1.undoEntry!);

    const b2 = applyBatch(board, { batchId: 'm2', expectedVersion: 1, ops: [{ op: 'move', ids: ['n1'], dx: 20, dy: 0 }] });
    expect(b2.status).toBe('applied');
    board = b2.board;
    history = recordUndoEntry(history, b2.undoEntry!);
    expect(board.nodes[0].geometry.x).toBe(30);

    // 1st undo -> x=10, version=3
    const u1 = undoFromHistory(board, history, board.version, { undoCommandId: 'undo-1' });
    expect(u1.status).toBe('undone');
    board = u1.board;
    history = u1.history;
    expect(board.version).toBe(3);
    expect(board.nodes[0].geometry.x).toBe(10);

    // 2nd undo -> x=0, version=4 (previously failed with VERSION_CONFLICT!)
    const u2 = undoFromHistory(board, history, board.version, { undoCommandId: 'undo-2' });
    expect(u2.status).toBe('undone');
    board = u2.board;
    history = u2.history;
    expect(board.version).toBe(4);
    expect(board.nodes[0].geometry.x).toBe(0);

    // Redo -> x=10, version=5
    const r1 = redoFromHistory(board, history, board.version, { redoCommandId: 'redo-1' });
    expect(r1.status).toBe('redone');
    board = r1.board;
    expect(board.version).toBe(5);
    expect(board.nodes[0].geometry.x).toBe(10);

    // Standalone undoBatch returns rejected instead of throwing when restored state breaks tightened limits
    const tightenedUndo = undoBatch(board, b1.undoEntry!, board.version, {
      limits: { maxNodes: 0, maxEdges: 0, maxGroups: 0, maxGroupDepth: 1 },
    });
    expect(tightenedUndo.status).toBe('rejected');
    if (tightenedUndo.status === 'rejected') expect(tightenedUndo.code).toBe('LIMIT_EXCEEDED');
  });

  it('bounds appliedCommandIds ring window and rejects overly long batchId', () => {
    let board = createBoard({ id: 'b-ring' });
    const tooLong = applyBatch(board, {
      batchId: 'x'.repeat(300),
      expectedVersion: 0,
      ops: [{ op: 'addNode', kind: 'note', geometry: { x: 0, y: 0, width: 50, height: 50, rotation: 0 } }],
    });
    expect(tooLong.status).toBe('rejected');
    if (tooLong.status === 'rejected') expect(tooLong.code).toBe('INVALID_COMMAND_ID');

    for (let i = 0; i < 6; i++) {
      const res = applyBatch(
        board,
        {
          batchId: `cmd-${i}`,
          expectedVersion: board.version,
          ops: [{ op: 'addNode', id: `n-${i}`, kind: 'note', geometry: { x: i * 10, y: 0, width: 40, height: 40, rotation: 0 } }],
        },
        { limits: { maxNodes: 100, maxEdges: 100, maxGroups: 10, maxGroupDepth: 4, maxAppliedCommandIds: 3 } },
      );
      expect(res.status).toBe('applied');
      board = res.board;
    }
    expect(board.appliedCommandIds).toEqual(['cmd-3', 'cmd-4', 'cmd-5']);
  });
});

describe('VSDX security hardening, writeVsdx round-trip, SVG export, and Mermaid exchange', () => {
  it('blocks prototype pollution, handles > inside quoted attrs, sanitizes C0/surrogates, rejects CRC/EOCD/duplicates, caps total shapes, and preserves groups', () => {
    // 1. Quoted '>' in XML attribute, prototype-pollution attribute, C0 entity, nested Visio group
    const vsdx = buildCustomZip([
      {
        name: '_rels/.rels',
        deflate: true,
        data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/>
</Relationships>`,
      },
      { name: 'visio/document.xml', data: '<VisioDocument/>' },
      {
        name: 'visio/_rels/document.xml.rels',
        data: `<Relationships><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`,
      },
      {
        name: 'visio/pages/pages.xml',
        data: `<Pages><Page ID="1" Name="Flow"><PageSheet><Cell N="PageWidth" V="11"/><Cell N="PageHeight" V="8.5"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`,
      },
      {
        name: 'visio/pages/_rels/pages.xml.rels',
        data: `<Relationships><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`,
      },
      {
        name: 'visio/pages/page1.xml',
        deflate: true,
        data: `<PageContents>
  <Shapes>
    <Shape ID="10" Type="Group" NameU="Container" __proto__="polluted" Name="A > B">
      <Cell N="PinX" V="4"/><Cell N="PinY" V="4"/><Cell N="Width" V="4"/><Cell N="Height" V="3"/>
      <Text>Group &#x0007;&#xD800;Title</Text>
      <Shapes>
        <Shape ID="11" NameU="Process">
          <Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1.5"/><Cell N="Height" V="0.8"/>
          <Text>Child &gt; 1</Text>
        </Shape>
      </Shapes>
    </Shape>
  </Shapes>
</PageContents>`,
      },
    ]);

    const res = importVsdxToBoard(vsdx);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(res.board.nodes.length).toBe(2);
    expect(res.board.groups.length).toBe(1);
    expect(res.board.nodes[0].text).toBe('Group Title');
    expect(res.board.nodes[1].text).toBe('Child > 1');
    expect(res.board.nodes[1].groupId).toBe(res.board.groups[0].id);
    validateGraph(res.board);

    // 2. Reject trailing garbage (EOCD comment length mismatch)
    const trailingZip = buildCustomZip([{ name: 'a.txt', data: 'hi' }], new Uint8Array([1, 2, 3, 4]));
    expect(() => importVsdxToBoard(trailingZip)).toThrow(VsdxError);

    // 3. Reject bad CRC-32
    const badCrcZip = buildCustomZip([{ name: '_rels/.rels', data: '<Relationships/>', badCrc: true }]);
    expect(() => importVsdxToBoard(badCrcZip)).toThrow(VsdxError);

    // 4. Reject duplicate entry names
    const dupZip = buildCustomZip([
      { name: 'visio/document.xml', data: '<VisioDocument/>' },
      { name: 'VISIO/document.xml', data: '<VisioDocument/>' },
    ]);
    expect(() => importVsdxToBoard(dupZip)).toThrow(VsdxError);

    // 5. Block page-reference amplification via maxTotalShapes
    const amplified = buildCustomZip([
      {
        name: '_rels/.rels',
        data: `<Relationships><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`,
      },
      { name: 'visio/document.xml', data: '<VisioDocument/>' },
      {
        name: 'visio/_rels/document.xml.rels',
        data: `<Relationships><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`,
      },
      {
        name: 'visio/pages/pages.xml',
        data: `<Pages>
          <Page ID="1" Name="P1"><Rel r:id="rId1"/></Page>
          <Page ID="2" Name="P2"><Rel r:id="rId1"/></Page>
          <Page ID="3" Name="P3"><Rel r:id="rId1"/></Page>
        </Pages>`,
      },
      {
        name: 'visio/pages/_rels/pages.xml.rels',
        data: `<Relationships><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`,
      },
      {
        name: 'visio/pages/page1.xml',
        data: `<PageContents><Shapes>
          <Shape ID="1" NameU="Process"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/></Shape>
          <Shape ID="2" NameU="Process"><Cell N="PinX" V="3"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/></Shape>
        </Shapes></PageContents>`,
      },
    ]);
    const capped = importVsdxToBoard(amplified, { limits: { maxTotalShapes: 3 } });
    expect(capped.board.nodes.length).toBe(3);
    expect(capped.losses.some((l) => l.code === 'shapes-truncated')).toBe(true);

    // 6. Enforce maxXmlElements
    expect(() => importVsdxToBoard(vsdx, { limits: { maxXmlElements: 3 } })).toThrow(VsdxError);
  });

  it('round-trips writeVsdx -> importVsdxToBoard cleanly', () => {
    const board = createBoard({
      id: 'b-rt',
      nodes: [
        makeNode('n1', 50, 50, { kind: 'rectangle', text: 'Ingress', layerIndex: 0 }),
        makeNode('n2', 260, 50, { kind: 'diamond', text: 'Auth?', layerIndex: 1 }),
        makeNode('n3', 480, 50, { kind: 'cylinder', text: 'Postgres', layerIndex: 2 }),
      ],
      edges: [
        {
          id: id('e1'),
          from: id('n1'),
          to: id('n2'),
          routing: 'straight',
          label: 'check',
          locked: false,
          layerIndex: 0,
          points: [{ x: 100, y: 80 }, { x: 310, y: 80 }],
        },
        {
          id: id('e2'),
          from: id('n2'),
          to: id('n3'),
          routing: 'straight',
          label: 'allow',
          locked: false,
          layerIndex: 1,
          points: [{ x: 310, y: 80 }, { x: 530, y: 80 }],
        },
      ],
    });

    const vsdxBytes = writeVsdx(board, { pageName: 'Architecture' });
    const reimported = importVsdxToBoard(vsdxBytes);
    expect(reimported.board.nodes.length).toBe(3);
    expect(reimported.board.edges.length).toBe(2);
    expect(reimported.board.nodes.map((n) => n.kind)).toEqual(['rectangle', 'diamond', 'cylinder']);
    expect(reimported.board.nodes.map((n) => n.text)).toEqual(['Ingress', 'Auth?', 'Postgres']);
    expect(reimported.board.edges.map((e) => e.label)).toEqual(['check', 'allow']);
  });

  it('exports all 19 shapes to XSS-safe SVG and round-trips Mermaid flowcharts', () => {
    const allShapeNodes = BOARD_NODE_KINDS.map((kind, i) =>
      makeNode(`shape-${i}`, (i % 5) * 140, Math.floor(i / 5) * 90, {
        kind,
        text: i === 0 ? '<script>alert("xss")</script>' : `Node ${kind}`,
        layerIndex: i,
      }),
    );
    const board = createBoard({
      id: 'b-all-shapes',
      nodes: allShapeNodes,
      edges: [
        {
          id: id('e1'),
          from: id('shape-0'),
          to: id('shape-3'),
          routing: 'curved',
          label: '<img onerror=alert(1)>',
          endHead: 'triangle',
          locked: false,
          layerIndex: 0,
          points: [{ x: 50, y: 30 }, { x: 200, y: 10 }, { x: 470, y: 30 }],
        },
      ],
    });

    const svg = exportBoardToSvg(board);
    expect(svg).toContain('<svg ');
    expect(svg).not.toContain('<script>');
    expect(svg).not.toContain('<img ');
    expect(svg).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    for (const kind of BOARD_NODE_KINDS) {
      expect(svg).toContain(`data-node-kind="${kind}"`);
    }

    const outline = summarizeBoardOutline(board);
    expect(outline.counts.nodes).toBe(19);
    expect(outline.counts.frames).toBe(2); // frame + swimlane

    // Mermaid import & export round-trip
    const mmdSource = `
      flowchart LR
        subgraph Core [Core Services]
          A[API Gateway] -->|auth| B{Authorized?}
          B -->|yes| C[(Database)]
        end
        B -.->|no| D([Reject])
    `;
    const imported = importMermaidToBoard(mmdSource);
    expect(imported.direction).toBe('LR');
    expect(imported.board.nodes.length).toBe(4);
    expect(imported.board.edges.length).toBe(3);
    expect(imported.board.groups.length).toBe(1);
    expect(imported.board.nodes.find((n) => n.text === 'Database')?.kind).toBe('cylinder');
    expect(imported.board.nodes.find((n) => n.text === 'Authorized?')?.kind).toBe('diamond');

    const exportedMmd = exportBoardToMermaid(imported.board, { direction: 'LR' });
    expect(exportedMmd).toContain('flowchart LR');
    expect(exportedMmd).toContain('subgraph ');
    expect(exportedMmd).toContain('Database');
  });
});
