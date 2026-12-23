<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Board, BoardEdge, BoardId, BoardNode, CommandBatch, ImportLoss } from '../../runtime/src/index.ts';

const props = withDefaults(
  defineProps<{
    board: Board;
    mode?: 'view' | 'edit';
    losses?: readonly ImportLoss[];
    locale?: string;
    disabled?: boolean;
  }>(),
  {
    mode: 'view',
    losses: () => [],
    locale: 'ru',
    disabled: false,
  },
);

const emit = defineEmits<{
  (e: 'command', batch: CommandBatch): void;
  (e: 'undo'): void;
  (e: 'openOriginal'): void;
  (e: 'select', ids: readonly BoardId[]): void;
}>();

const selectedIds = ref<readonly BoardId[]>([]);
const isReadOnly = computed(() => props.disabled || props.mode !== 'edit');

const sortedNodes = computed<readonly BoardNode[]>(() =>
  [...props.board.nodes].sort((a, b) => a.layerIndex - b.layerIndex),
);

const sortedEdges = computed<readonly BoardEdge[]>(() =>
  [...props.board.edges].sort((a, b) => a.layerIndex - b.layerIndex),
);

const viewBox = computed(() => {
  if (props.board.nodes.length === 0) return '0 0 800 600';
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
  const pad = 40;
  return `${minX - pad} ${minY - pad} ${Math.max(200, maxX - minX + pad * 2)} ${Math.max(200, maxY - minY + pad * 2)}`;
});

function edgePath(edge: BoardEdge): string {
  if (edge.points.length < 2) return '';
  const [first, ...rest] = edge.points;
  return `M ${first.x} ${first.y} ${rest.map((pt) => `L ${pt.x} ${pt.y}`).join(' ')}`;
}

function selectNode(id: BoardId): void {
  selectedIds.value = [id];
  emit('select', selectedIds.value);
}

function nudgeSelected(dx: number, dy: number): void {
  if (isReadOnly.value || selectedIds.value.length === 0) return;
  emit('command', {
    batchId: `ui-move-${props.board.version}-${Date.now()}`,
    expectedVersion: props.board.version,
    ops: [{ op: 'move', ids: [...selectedIds.value], dx, dy }],
  });
}

function requestUndo(): void {
  if (isReadOnly.value) return;
  emit('undo');
}
</script>

<template>
  <section class="vaulter-board" :data-mode="isReadOnly ? 'view' : 'edit'" :lang="locale">
    <header class="vaulter-board__toolbar">
      <span class="vaulter-board__meta">v{{ board.version }}</span>
      <button v-if="board.source?.readOnlyOriginal" type="button" @click="emit('openOriginal')">
        Original
      </button>
      <template v-if="!isReadOnly">
        <button type="button" :disabled="selectedIds.length === 0" @click="nudgeSelected(10, 0)">
          +X
        </button>
        <button type="button" :disabled="selectedIds.length === 0" @click="nudgeSelected(0, 10)">
          +Y
        </button>
        <button type="button" @click="requestUndo">Undo</button>
      </template>
    </header>

    <aside v-if="losses.length > 0" class="vaulter-board__losses" role="status">
      <ul>
        <li v-for="(loss, idx) in losses" :key="`${loss.pageId}-${loss.shapeId ?? idx}-${loss.code}`">
          <strong>{{ loss.page }}</strong>: {{ loss.code }} — {{ loss.message }}
        </li>
      </ul>
    </aside>

    <svg class="vaulter-board__canvas" :viewBox="viewBox" role="img" aria-label="Board diagram">
      <g class="vaulter-board__edges">
        <path
          v-for="edge in sortedEdges"
          :key="edge.id"
          :d="edgePath(edge)"
          fill="none"
          stroke="#253247"
          stroke-width="2"
          :data-edge-id="edge.id"
        />
      </g>
      <g class="vaulter-board__nodes">
        <g
          v-for="node in sortedNodes"
          :key="node.id"
          :transform="`translate(${node.geometry.x}, ${node.geometry.y}) rotate(${node.geometry.rotation}, ${node.geometry.width / 2}, ${node.geometry.height / 2})`"
          :data-node-id="node.id"
          :data-node-kind="node.kind"
          :data-locked="node.locked ? 'true' : 'false'"
          @click="selectNode(node.id)"
        >
          <rect
            :width="node.geometry.width"
            :height="node.geometry.height"
            :rx="node.kind === 'roundedRectangle' ? 8 : 0"
            :fill="node.kind === 'unknown' ? '#fef3c7' : '#ffffff'"
            :stroke="selectedIds.includes(node.id) ? '#0869d6' : '#253247'"
            :stroke-dasharray="node.kind === 'unknown' ? '4 4' : undefined"
            stroke-width="1.5"
          />
          <text
            :x="node.geometry.width / 2"
            :y="node.geometry.height / 2"
            text-anchor="middle"
            dominant-baseline="middle"
            font-size="12"
            fill="#1f2937"
          >
            {{ node.text }}
          </text>
        </g>
      </g>
    </svg>
  </section>
</template>
