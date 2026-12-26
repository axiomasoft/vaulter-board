<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  BOARD_NODE_KINDS,
  buildEdgePathData,
  isSafeColor,
  resolveGroupMembers,
  type Board,
  type BoardAlignment,
  type BoardArrowhead,
  type BoardDistributionAxis,
  type BoardEdge,
  type BoardId,
  type BoardLayerOrder,
  type BoardNode,
  type BoardNodeKind,
  type CommandBatch,
  type ImportLoss,
} from '@vaulter/board-runtime';

const props = withDefaults(
  defineProps<{
    board: Board;
    mode?: 'view' | 'edit';
    losses?: readonly ImportLoss[];
    locale?: string;
    disabled?: boolean;
    canUndo?: boolean;
    canRedo?: boolean;
  }>(),
  {
    mode: 'view',
    losses: () => [],
    locale: 'en',
    disabled: false,
    canUndo: true,
    canRedo: false,
  },
);

const emit = defineEmits<{
  (e: 'command', batch: CommandBatch): void;
  (e: 'undo'): void;
  (e: 'redo'): void;
  (e: 'openOriginal'): void;
  (e: 'select', ids: readonly BoardId[]): void;
}>();

const selectedIds = ref<readonly BoardId[]>([]);
const newNodeKind = ref<BoardNodeKind>('rectangle');
const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const dragging = ref(false);
const dragOrigin = ref<{ x: number; y: number } | null>(null);
const dragDelta = ref<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
const panning = ref(false);
const panStart = ref<{ x: number; y: number; baseX: number; baseY: number } | null>(null);

const isReadOnly = computed(() => props.disabled || props.mode !== 'edit');

const sortedNodes = computed<readonly BoardNode[]>(() =>
  [...props.board.nodes].sort((a, b) => a.layerIndex - b.layerIndex),
);

const sortedEdges = computed<readonly BoardEdge[]>(() =>
  [...props.board.edges].sort((a, b) => a.layerIndex - b.layerIndex),
);

const nodesById = computed(() => new Map(props.board.nodes.map((node) => [node.id, node])));

interface GroupBox {
  readonly id: BoardId;
  readonly name: string;
  readonly locked: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const groupBoxes = computed<readonly GroupBox[]>(() => {
  const boxes: GroupBox[] = [];
  for (const group of [...props.board.groups].sort((a, b) => a.layerIndex - b.layerIndex)) {
    try {
      const expanded = resolveGroupMembers(props.board, group.id);
      const members = [...expanded.nodeIds]
        .map((id) => nodesById.value.get(id))
        .filter((n): n is BoardNode => n !== undefined);
      if (members.length === 0) continue;
      const x1 = Math.min(...members.map((n) => n.geometry.x)) - 12;
      const y1 = Math.min(...members.map((n) => n.geometry.y)) - 12;
      const x2 = Math.max(...members.map((n) => n.geometry.x + n.geometry.width)) + 12;
      const y2 = Math.max(...members.map((n) => n.geometry.y + n.geometry.height)) + 12;
      boxes.push({
        id: group.id,
        name: group.name ?? '',
        locked: group.locked,
        x: x1,
        y: y1,
        width: x2 - x1,
        height: y2 - y1,
      });
    } catch {
      // Skip malformed groups safely in view rendering.
    }
  }
  return boxes;
});

const baseBounds = computed(() => {
  if (props.board.nodes.length === 0) {
    return { x: 0, y: 0, width: 800, height: 600 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of props.board.nodes) {
    minX = Math.min(minX, node.geometry.x);
    minY = Math.min(minY, node.geometry.y);
    maxX = Math.max(maxX, node.geometry.x + node.geometry.width);
    maxY = Math.max(maxY, node.geometry.y + node.geometry.height);
  }
  const pad = 48;
  return {
    x: minX - pad,
    y: minY - pad,
    width: Math.max(240, maxX - minX + pad * 2),
    height: Math.max(200, maxY - minY + pad * 2),
  };
});

const viewBox = computed(() => {
  const b = baseBounds.value;
  const scaledW = b.width / zoom.value;
  const scaledH = b.height / zoom.value;
  const cx = b.x + b.width / 2 - panX.value;
  const cy = b.y + b.height / 2 - panY.value;
  return `${cx - scaledW / 2} ${cy - scaledH / 2} ${scaledW} ${scaledH}`;
});

function createBatchId(prefix: string): string {
  const cryptoApi = globalThis.crypto;
  const uuid =
    cryptoApi && typeof cryptoApi.randomUUID === 'function'
      ? cryptoApi.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `ui-${prefix}-${uuid}`;
}

function emitBatch(prefix: string, ops: CommandBatch['ops']): void {
  if (isReadOnly.value || ops.length === 0) return;
  emit('command', {
    batchId: createBatchId(prefix),
    expectedVersion: props.board.version,
    ops,
  });
}

function defaultFill(kind: BoardNodeKind): string {
  switch (kind) {
    case 'note':
      return '#fef9c3';
    case 'frame':
    case 'container':
      return '#f8fafc';
    case 'swimlane':
      return '#f1f5f9';
    case 'comment':
      return '#eff6ff';
    case 'unknown':
      return '#fef3c7';
    case 'text':
      return 'none';
    case 'image':
      return '#e2e8f0';
    case 'diamond':
      return '#eef2ff';
    case 'cylinder':
      return '#ecfeff';
    case 'cloud':
      return '#f0f9ff';
    default:
      return '#ffffff';
  }
}

function nodeFill(node: BoardNode): string {
  return node.style?.fill && isSafeColor(node.style.fill) ? node.style.fill : defaultFill(node.kind);
}

function nodeStroke(node: BoardNode): string {
  if (selectedIds.value.includes(node.id)) return '#0869d6';
  if (node.style?.stroke && isSafeColor(node.style.stroke)) return node.style.stroke;
  if (node.kind === 'text') return 'none';
  if (node.kind === 'unknown') return '#b45309';
  return '#253247';
}

function nodeDash(node: BoardNode): string | undefined {
  if (node.style?.dash === 'dashed') return '6 4';
  if (node.style?.dash === 'dotted') return '2 3';
  if (node.kind === 'unknown' || node.kind === 'container') return '5 4';
  return undefined;
}

function nodeTransform(node: BoardNode): string {
  const isDragged = dragging.value && selectedIds.value.includes(node.id) && !node.locked;
  const x = node.geometry.x + (isDragged ? dragDelta.value.dx : 0);
  const y = node.geometry.y + (isDragged ? dragDelta.value.dy : 0);
  return `translate(${x}, ${y}) rotate(${node.geometry.rotation}, ${node.geometry.width / 2}, ${node.geometry.height / 2})`;
}

function edgePath(edge: BoardEdge): string {
  return buildEdgePathData(edge);
}

function edgeMidpoint(edge: BoardEdge): { x: number; y: number } | null {
  if (edge.points.length === 0) return null;
  if (edge.points.length === 2) {
    return {
      x: (edge.points[0].x + edge.points[1].x) / 2,
      y: (edge.points[0].y + edge.points[1].y) / 2,
    };
  }
  return edge.points[Math.floor(edge.points.length / 2)];
}

function markerUrl(head: BoardArrowhead | undefined): string | undefined {
  if (!head || head === 'none') return undefined;
  return `url(#vb-vue-${head})`;
}

function diamondPoints(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  return `${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`;
}

function parallelogramPoints(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const skew = Math.min(w * 0.2, 24);
  return `${skew},0 ${w},0 ${w - skew},${h} 0,${h}`;
}

function hexagonPoints(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const inset = Math.min(w * 0.22, 24);
  return `${inset},0 ${w - inset},0 ${w},${h / 2} ${w - inset},${h} ${inset},${h} 0,${h / 2}`;
}

function trianglePoints(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  return `${w / 2},0 ${w},${h} 0,${h}`;
}

function cylinderPath(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const ry = Math.min(h * 0.16, 14);
  return `M 0 ${ry} L 0 ${h - ry} A ${w / 2} ${ry} 0 0 0 ${w} ${h - ry} L ${w} ${ry} A ${w / 2} ${ry} 0 0 0 0 ${ry} Z`;
}

function documentPath(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const wave = Math.min(h * 0.15, 14);
  return `M 0 0 L ${w} 0 L ${w} ${h - wave} Q ${w * 0.75} ${h - wave * 2} ${w / 2} ${h - wave} T 0 ${h - wave} Z`;
}

function cloudPath(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  return (
    `M ${w * 0.25} ${h * 0.8} ` +
    `C ${w * 0.05} ${h * 0.8}, ${w * 0.02} ${h * 0.5}, ${w * 0.18} ${h * 0.45} ` +
    `C ${w * 0.15} ${h * 0.2}, ${w * 0.42} ${h * 0.1}, ${w * 0.55} ${h * 0.25} ` +
    `C ${w * 0.7} ${h * 0.1}, ${w * 0.92} ${h * 0.25}, ${w * 0.85} ${h * 0.48} ` +
    `C ${w * 0.98} ${h * 0.55}, ${w * 0.94} ${h * 0.8}, ${w * 0.76} ${h * 0.8} Z`
  );
}

function notePath(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const fold = Math.min(16, w * 0.2, h * 0.2);
  return `M 0 0 L ${w - fold} 0 L ${w} ${fold} L ${w} ${h} L 0 ${h} Z`;
}

function noteFoldPath(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const fold = Math.min(16, w * 0.2, h * 0.2);
  return `M ${w - fold} 0 L ${w - fold} ${fold} L ${w} ${fold}`;
}

function commentPath(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const tail = Math.min(12, h * 0.25);
  const bodyH = Math.max(0, h - tail);
  return `M 8 0 H ${w - 8} Q ${w} 0 ${w} 8 V ${bodyH - 8} Q ${w} ${bodyH} ${w - 8} ${bodyH} H 24 L 10 ${h} L 14 ${bodyH} H 8 Q 0 ${bodyH} 0 ${bodyH - 8} V 8 Q 0 0 8 0 Z`;
}

function selectNode(id: BoardId, event?: MouseEvent): void {
  if (event?.shiftKey) {
    selectedIds.value = selectedIds.value.includes(id)
      ? selectedIds.value.filter((item) => item !== id)
      : [...selectedIds.value, id];
  } else {
    selectedIds.value = [id];
  }
  emit('select', selectedIds.value);
}

function clearSelection(): void {
  if (selectedIds.value.length === 0) return;
  selectedIds.value = [];
  emit('select', []);
}

function onNodePointerDown(node: BoardNode, event: PointerEvent): void {
  if (event.button !== 0) return;
  event.stopPropagation();
  if (!selectedIds.value.includes(node.id)) {
    selectNode(node.id, event);
  }
  if (isReadOnly.value || node.locked) return;
  dragging.value = true;
  dragOrigin.value = { x: event.clientX, y: event.clientY };
  dragDelta.value = { dx: 0, dy: 0 };
}

function onCanvasPointerDown(event: PointerEvent): void {
  if (event.button === 1 || event.altKey) {
    panning.value = true;
    panStart.value = { x: event.clientX, y: event.clientY, baseX: panX.value, baseY: panY.value };
    return;
  }
  if (event.target === event.currentTarget) {
    clearSelection();
  }
}

function onCanvasPointerMove(event: PointerEvent): void {
  if (panning.value && panStart.value) {
    panX.value = panStart.value.baseX + (event.clientX - panStart.value.x) / zoom.value;
    panY.value = panStart.value.baseY + (event.clientY - panStart.value.y) / zoom.value;
    return;
  }
  if (dragging.value && dragOrigin.value) {
    dragDelta.value = {
      dx: Math.round((event.clientX - dragOrigin.value.x) / zoom.value),
      dy: Math.round((event.clientY - dragOrigin.value.y) / zoom.value),
    };
  }
}

function onCanvasPointerUp(): void {
  if (panning.value) {
    panning.value = false;
    panStart.value = null;
  }
  if (dragging.value) {
    const { dx, dy } = dragDelta.value;
    dragging.value = false;
    dragOrigin.value = null;
    dragDelta.value = { dx: 0, dy: 0 };
    if ((dx !== 0 || dy !== 0) && selectedIds.value.length > 0) {
      emitBatch('drag', [{ op: 'move', ids: [...selectedIds.value], dx, dy }]);
    }
  }
}

function onWheel(event: WheelEvent): void {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const factor = event.deltaY < 0 ? 1.1 : 0.9;
  zoom.value = Math.max(0.25, Math.min(4, Math.round(zoom.value * factor * 100) / 100));
}

function adjustZoom(delta: number): void {
  zoom.value = Math.max(0.25, Math.min(4, Math.round((zoom.value + delta) * 100) / 100));
}

function resetView(): void {
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
}

function nudgeSelected(dx: number, dy: number): void {
  if (selectedIds.value.length === 0) return;
  emitBatch('move', [{ op: 'move', ids: [...selectedIds.value], dx, dy }]);
}

function addNode(): void {
  const offset = (props.board.nodes.length % 8) * 24;
  emitBatch('add', [
    {
      op: 'addNode',
      kind: newNodeKind.value,
      geometry: { x: 80 + offset, y: 80 + offset, width: 140, height: 72, rotation: 0 },
      text: newNodeKind.value,
    },
  ]);
}

function groupSelected(): void {
  if (selectedIds.value.length < 2) return;
  emitBatch('group', [{ op: 'group', memberIds: [...selectedIds.value], name: 'Group' }]);
}

function toggleLock(lock: boolean): void {
  if (selectedIds.value.length === 0) return;
  emitBatch(lock ? 'lock' : 'unlock', [{ op: lock ? 'lock' : 'unlock', ids: [...selectedIds.value] }]);
}

function alignSelected(alignment: BoardAlignment): void {
  if (selectedIds.value.length < 2) return;
  emitBatch('align', [{ op: 'alignNodes', ids: [...selectedIds.value], alignment }]);
}

function distributeSelected(axis: BoardDistributionAxis): void {
  if (selectedIds.value.length < 3) return;
  emitBatch('dist', [{ op: 'distributeNodes', ids: [...selectedIds.value], axis }]);
}

function reorderSelected(to: BoardLayerOrder): void {
  if (selectedIds.value.length === 0) return;
  emitBatch('reorder', [{ op: 'reorder', ids: [...selectedIds.value], to }]);
}

function deleteSelected(): void {
  if (selectedIds.value.length === 0) return;
  emitBatch('delete', [{ op: 'delete', ids: [...selectedIds.value] }]);
  clearSelection();
}

function requestUndo(): void {
  if (isReadOnly.value || !props.canUndo) return;
  emit('undo');
}

function requestRedo(): void {
  if (isReadOnly.value || !props.canRedo) return;
  emit('redo');
}
</script>

<template>
  <section class="vaulter-board" :data-mode="isReadOnly ? 'view' : 'edit'" :lang="locale">
    <header class="vaulter-board__toolbar">
      <div class="vaulter-board__toolbar-group">
        <span class="vaulter-board__meta">v{{ board.version }}</span>
        <span v-if="isReadOnly" class="vaulter-board__badge">View</span>
        <button v-if="board.source?.readOnlyOriginal" type="button" @click="emit('openOriginal')">
          Original
        </button>
      </div>

      <div class="vaulter-board__toolbar-group">
        <button type="button" aria-label="Zoom out" @click="adjustZoom(-0.2)">-</button>
        <span class="vaulter-board__meta">{{ Math.round(zoom * 100) }}%</span>
        <button type="button" aria-label="Zoom in" @click="adjustZoom(0.2)">+</button>
        <button type="button" @click="resetView">Fit</button>
      </div>

      <template v-if="!isReadOnly">
        <div class="vaulter-board__toolbar-group">
          <select v-model="newNodeKind" aria-label="Shape kind">
            <option v-for="kind in BOARD_NODE_KINDS" :key="kind" :value="kind">
              {{ kind }}
            </option>
          </select>
          <button type="button" data-action="add-node" @click="addNode">Add</button>
        </div>

        <div class="vaulter-board__toolbar-group">
          <button type="button" :disabled="selectedIds.length === 0" @click="nudgeSelected(10, 0)">
            +X
          </button>
          <button type="button" :disabled="selectedIds.length === 0" @click="nudgeSelected(0, 10)">
            +Y
          </button>
          <button type="button" :disabled="selectedIds.length < 2" @click="groupSelected">
            Group
          </button>
          <button type="button" :disabled="selectedIds.length === 0" @click="toggleLock(true)">
            Lock
          </button>
          <button type="button" :disabled="selectedIds.length === 0" @click="toggleLock(false)">
            Unlock
          </button>
          <button type="button" :disabled="selectedIds.length === 0" @click="reorderSelected('front')">
            Front
          </button>
          <button type="button" :disabled="selectedIds.length === 0" @click="deleteSelected">
            Delete
          </button>
        </div>

        <div class="vaulter-board__toolbar-group">
          <button type="button" :disabled="selectedIds.length < 2" @click="alignSelected('left')">
            Align L
          </button>
          <button type="button" :disabled="selectedIds.length < 2" @click="alignSelected('center')">
            Align C
          </button>
          <button type="button" :disabled="selectedIds.length < 2" @click="alignSelected('top')">
            Align T
          </button>
          <button type="button" :disabled="selectedIds.length < 3" @click="distributeSelected('horizontal')">
            Dist H
          </button>
        </div>

        <div class="vaulter-board__toolbar-group">
          <button type="button" data-action="undo" :disabled="!canUndo" @click="requestUndo">Undo</button>
          <button type="button" data-action="redo" :disabled="!canRedo" @click="requestRedo">Redo</button>
        </div>
      </template>
    </header>

    <aside v-if="losses.length > 0" class="vaulter-board__losses" role="status">
      <ul>
        <li v-for="(loss, idx) in losses" :key="`${loss.pageId}-${loss.shapeId ?? idx}-${loss.code}`">
          <strong>{{ loss.page }}</strong>: {{ loss.code }} — {{ loss.message }}
        </li>
      </ul>
    </aside>

    <div class="vaulter-board__viewport">
      <svg
        class="vaulter-board__canvas"
        :viewBox="viewBox"
        role="img"
        aria-label="Board diagram"
        @pointerdown="onCanvasPointerDown"
        @pointermove="onCanvasPointerMove"
        @pointerup="onCanvasPointerUp"
        @pointerleave="onCanvasPointerUp"
        @wheel="onWheel"
      >
        <defs>
          <marker id="vb-vue-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="#253247" stroke-width="1.6" />
          </marker>
          <marker id="vb-vue-triangle" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <polygon points="0,1 10,5 0,9" fill="#253247" />
          </marker>
          <marker id="vb-vue-diamond" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
            <polygon points="1,6 6,1 11,6 6,11" fill="#ffffff" stroke="#253247" stroke-width="1.5" />
          </marker>
          <marker id="vb-vue-circle" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <circle cx="5" cy="5" r="3.5" fill="#ffffff" stroke="#253247" stroke-width="1.5" />
          </marker>
        </defs>

        <g class="vaulter-board__groups">
          <g v-for="group in groupBoxes" :key="group.id" :data-group-id="group.id">
            <rect
              class="vaulter-board__group-outline"
              :x="group.x"
              :y="group.y"
              :width="group.width"
              :height="group.height"
              rx="8"
            />
            <text
              v-if="group.name"
              class="vaulter-board__group-label"
              :x="group.x + 8"
              :y="group.y - 4"
            >
              {{ group.name }}{{ group.locked ? ' [locked]' : '' }}
            </text>
          </g>
        </g>

        <g class="vaulter-board__edges">
          <g v-for="edge in sortedEdges" :key="edge.id" :data-edge-id="edge.id">
            <path
              :d="edgePath(edge)"
              fill="none"
              :stroke="edge.style?.stroke && isSafeColor(edge.style.stroke) ? edge.style.stroke : '#253247'"
              :stroke-width="edge.style?.strokeWidth ?? 2"
              :stroke-dasharray="edge.style?.dash === 'dashed' ? '6 4' : edge.style?.dash === 'dotted' ? '2 3' : undefined"
              :marker-start="markerUrl(edge.startHead)"
              :marker-end="markerUrl(edge.endHead ?? 'arrow')"
            />
            <g v-if="edge.label && edgeMidpoint(edge)" class="vaulter-board__edge-label">
              <rect
                class="vaulter-board__edge-label-bg"
                :x="edgeMidpoint(edge)!.x - Math.max(20, edge.label.length * 4)"
                :y="edgeMidpoint(edge)!.y - 16"
                :width="Math.max(40, edge.label.length * 8)"
                height="18"
                rx="4"
              />
              <text
                :x="edgeMidpoint(edge)!.x"
                :y="edgeMidpoint(edge)!.y - 7"
                text-anchor="middle"
                dominant-baseline="middle"
                font-size="11"
                fill="#1e293b"
              >
                {{ edge.label }}
              </text>
            </g>
          </g>
        </g>

        <g class="vaulter-board__nodes">
          <g
            v-for="node in sortedNodes"
            :key="node.id"
            class="vaulter-board__node"
            :class="{ 'vaulter-board__node--dragging': dragging && selectedIds.includes(node.id) }"
            :transform="nodeTransform(node)"
            :opacity="node.style?.opacity ?? 1"
            :data-node-id="node.id"
            :data-node-kind="node.kind"
            :data-locked="node.locked ? 'true' : 'false'"
            @click.stop="selectNode(node.id, $event)"
            @pointerdown="onNodePointerDown(node, $event)"
          >
            <ellipse
              v-if="node.kind === 'ellipse'"
              :cx="node.geometry.width / 2"
              :cy="node.geometry.height / 2"
              :rx="node.geometry.width / 2"
              :ry="node.geometry.height / 2"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <polygon
              v-else-if="node.kind === 'diamond'"
              :points="diamondPoints(node)"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <polygon
              v-else-if="node.kind === 'parallelogram'"
              :points="parallelogramPoints(node)"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <polygon
              v-else-if="node.kind === 'hexagon'"
              :points="hexagonPoints(node)"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <polygon
              v-else-if="node.kind === 'triangle'"
              :points="trianglePoints(node)"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <template v-else-if="node.kind === 'cylinder'">
              <path
                :d="cylinderPath(node)"
                :fill="nodeFill(node)"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
              <ellipse
                :cx="node.geometry.width / 2"
                :cy="Math.min(node.geometry.height * 0.16, 14)"
                :rx="node.geometry.width / 2"
                :ry="Math.min(node.geometry.height * 0.16, 14)"
                :fill="nodeFill(node)"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
            </template>
            <path
              v-else-if="node.kind === 'document'"
              :d="documentPath(node)"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <path
              v-else-if="node.kind === 'cloud'"
              :d="cloudPath(node)"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <template v-else-if="node.kind === 'note'">
              <path
                :d="notePath(node)"
                :fill="nodeFill(node)"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
              <path
                :d="noteFoldPath(node)"
                fill="none"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
            </template>
            <template v-else-if="node.kind === 'frame'">
              <rect
                :width="node.geometry.width"
                :height="node.geometry.height"
                rx="6"
                :fill="nodeFill(node)"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
              <line
                x1="0"
                :y1="Math.min(28, node.geometry.height * 0.3)"
                :x2="node.geometry.width"
                :y2="Math.min(28, node.geometry.height * 0.3)"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
            </template>
            <template v-else-if="node.kind === 'swimlane'">
              <rect
                :width="node.geometry.width"
                :height="node.geometry.height"
                :fill="nodeFill(node)"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
              <rect
                :width="node.geometry.width"
                :height="Math.min(32, node.geometry.height * 0.3)"
                fill="#e2e8f0"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
            </template>
            <path
              v-else-if="node.kind === 'comment'"
              :d="commentPath(node)"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-width="node.style?.strokeWidth ?? 1.5"
            />
            <template v-else-if="node.kind === 'image'">
              <rect
                :width="node.geometry.width"
                :height="node.geometry.height"
                rx="4"
                :fill="nodeFill(node)"
                :stroke="nodeStroke(node)"
                :stroke-width="node.style?.strokeWidth ?? 1.5"
              />
              <line
                x1="0"
                y1="0"
                :x2="node.geometry.width"
                :y2="node.geometry.height"
                :stroke="nodeStroke(node)"
                stroke-width="1"
                stroke-opacity="0.35"
              />
              <line
                :x1="node.geometry.width"
                y1="0"
                x2="0"
                :y2="node.geometry.height"
                :stroke="nodeStroke(node)"
                stroke-width="1"
                stroke-opacity="0.35"
              />
            </template>
            <rect
              v-else
              :width="node.geometry.width"
              :height="node.geometry.height"
              :rx="node.kind === 'terminator' ? Math.min(node.geometry.width, node.geometry.height) / 2 : node.kind === 'roundedRectangle' ? 10 : node.kind === 'container' ? 8 : 0"
              :fill="nodeFill(node)"
              :stroke="nodeStroke(node)"
              :stroke-dasharray="nodeDash(node)"
              :stroke-width="node.style?.strokeWidth ?? (node.kind === 'text' ? 0 : 1.5)"
            />

            <text
              :x="node.geometry.width / 2"
              :y="node.kind === 'frame' || node.kind === 'swimlane' ? 15 : node.geometry.height / 2"
              text-anchor="middle"
              dominant-baseline="middle"
              :font-size="node.style?.fontSize ?? 12"
              :fill="node.style?.textColor && isSafeColor(node.style.textColor) ? node.style.textColor : '#1f2937'"
            >
              {{ node.text }}
            </text>
          </g>
        </g>
      </svg>
    </div>
  </section>
</template>
