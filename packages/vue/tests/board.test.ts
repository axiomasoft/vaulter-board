// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { BOARD_NODE_KINDS, assertOpaqueId, createBoard, type BoardNode, type CommandBatch } from '@vaulter/board-runtime';
import {
  BOARD_MIME_TYPES,
  BOARD_STATIC_VIEWER_KEY,
  BOARD_VIEWER_KEY,
  BoardApiError,
  VaulterBoard,
  createBoardClient,
} from '../src/index.ts';

function buildAllShapesBoard() {
  const nodes: BoardNode[] = BOARD_NODE_KINDS.map((kind, idx) => ({
    id: assertOpaqueId(`n-${idx}`),
    kind,
    geometry: { x: (idx % 5) * 140, y: Math.floor(idx / 5) * 90, width: 120, height: 64, rotation: 0 },
    text: `Shape ${kind}`,
    locked: false,
    layerIndex: idx,
    groupId: null,
  }));

  return createBoard({
    id: 'vue-board-1',
    nodes,
    edges: [
      {
        id: assertOpaqueId('e-1'),
        from: assertOpaqueId('n-0'),
        to: assertOpaqueId('n-1'),
        routing: 'curved',
        label: 'flows to',
        startHead: 'circle',
        endHead: 'triangle',
        locked: false,
        layerIndex: 0,
        points: [
          { x: 60, y: 32 },
          { x: 130, y: 12 },
          { x: 200, y: 32 },
        ],
      },
    ],
  });
}

describe('VaulterBoard component and client', () => {
  it('exports canonical viewer keys and MIME types', () => {
    expect(BOARD_VIEWER_KEY).toBe('vaulter/board');
    expect(BOARD_STATIC_VIEWER_KEY).toBe('vaulter/board-static');
    expect(BOARD_MIME_TYPES).toEqual([
      'application/vnd.vaulter.board+json',
      'application/vnd.ms-visio.drawing',
    ]);
  });

  it('renders all 19 BoardNodeKind shapes, edges, labels, and arrowheads', () => {
    const wrapper = mount(VaulterBoard, {
      props: { board: buildAllShapesBoard(), mode: 'edit', canUndo: true, canRedo: true },
    });

    for (const kind of BOARD_NODE_KINDS) {
      expect(wrapper.find(`[data-node-kind="${kind}"]`).exists()).toBe(true);
    }
    expect(wrapper.find('[data-edge-id="e-1"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('flows to');
  });

  it('emits UUID-keyed command batches in edit mode and hides write controls in view mode', async () => {
    const board = buildAllShapesBoard();
    const wrapper = mount(VaulterBoard, {
      props: { board, mode: 'edit', canUndo: true, canRedo: true },
    });

    await wrapper.find('[data-node-id="n-0"]').trigger('click');
    await wrapper.find('[data-node-id="n-1"]').trigger('click', { shiftKey: true });

    const alignBtn = wrapper.findAll('button').find((b) => b.text() === 'Align L');
    expect(alignBtn).toBeDefined();
    await alignBtn!.trigger('click');

    const emitted = wrapper.emitted('command');
    expect(emitted).toBeTruthy();
    const batch = emitted![0][0] as CommandBatch;
    expect(batch.batchId).toMatch(/^ui-align-[0-9a-f-]{36}$/i);
    expect(batch.expectedVersion).toBe(0);
    expect(batch.ops[0]).toEqual({
      op: 'alignNodes',
      ids: ['n-0', 'n-1'],
      alignment: 'left',
    });

    await wrapper.find('[data-action="undo"]').trigger('click');
    await wrapper.find('[data-action="redo"]').trigger('click');
    expect(wrapper.emitted('undo')).toHaveLength(1);
    expect(wrapper.emitted('redo')).toHaveLength(1);

    const viewWrapper = mount(VaulterBoard, {
      props: { board, mode: 'view' },
    });
    expect(viewWrapper.find('[data-action="add-node"]').exists()).toBe(false);
    expect(viewWrapper.find('[data-action="undo"]').exists()).toBe(false);
  });

  it('sends If-Match / X-Vaulter-If-Match / Idempotency-Key and parses RFC 9457 ProblemDetails', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/batches')) {
        return new Response(
          JSON.stringify({
            type: 'https://vaulter.dev/problems/precondition-failed',
            title: 'Precondition Failed',
            status: 412,
            code: 'precondition_failed',
            detail: 'Board version has moved',
            retryable: false,
            request_id: 'req-123',
            meta: {},
          }),
          { status: 412, headers: { 'Content-Type': 'application/problem+json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            node_id: 'node-1',
            document_id: 'doc-1',
            etag: '"node-1.1.0"',
            generation: 1,
            position: 0,
            editable: true,
            board: createBoard({ id: 'brd-1' }),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"node-1.1.0"' } },
      );
    };

    const client = createBoardClient({ baseUrl: '/api/vaulter-board/v1', fetchImpl: mockFetch });
    const snapshot = await client.getBoard('node-1');
    expect(snapshot.etag).toBe('"node-1.1.0"');
    expect(snapshot.nodeId).toBe('node-1');

    await expect(
      client.applyBatch(
        'node-1',
        { batchId: 'b-1', expectedVersion: 0, ops: [{ op: 'lock', ids: ['n1'] }] },
        '"node-1.1.0"',
      ),
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof BoardApiError && err.status === 412 && err.code === 'precondition_failed' && err.requestId === 'req-123';
    });

    const batchHeaders = calls[1].init?.headers as Record<string, string>;
    expect(batchHeaders['If-Match']).toBe('"node-1.1.0"');
    expect(batchHeaders['X-Vaulter-If-Match']).toBe('"node-1.1.0"');
    expect(batchHeaders['Idempotency-Key']).toBe('b-1');
  });
});
