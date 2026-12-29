import {
  assertOpaqueId,
  BoardGraphError,
  cloneEdge,
  cloneEdgeStyle,
  cloneGroup,
  cloneMeta,
  cloneNode,
  cloneNodeStyle,
  createOpaqueId,
  DEFAULT_GRAPH_LIMITS,
  isValidAlignment,
  isValidArrowhead,
  isValidDistributionAxis,
  isValidEdgeRouting,
  isValidLayerOrder,
  isValidNodeKind,
  recomputeEdgePoints,
  resolveGroupMembers,
  validateGraph,
  type Board,
  type BoardAlignment,
  type BoardArrowhead,
  type BoardDistributionAxis,
  type BoardEdge,
  type BoardEdgeRouting,
  type BoardEdgeStyle,
  type BoardGroup,
  type BoardId,
  type BoardLayerOrder,
  type BoardMetaValue,
  type BoardNode,
  type BoardNodeKind,
  type BoardNodeStyle,
  type GraphErrorCode,
  type GraphLimits,
  type NodeGeometry,
} from './graph.ts';

export const MAX_BATCH_OPS = 200;

export const OP_CATALOG = [
  {
    name: 'addNode',
    fields: 'id?, kind, geometry, text?, locked?, layerIndex?, groupId?, style?, meta?',
    does: 'adds a new node with an opaque id',
  },
  {
    name: 'updateNode',
    fields: 'id, text?, kind?, style?, meta?',
    does: 'updates text, kind, style, or metadata on an unlocked node',
  },
  {
    name: 'resizeNode',
    fields: 'id, width, height, x?, y?',
    does: 'resizes an unlocked node and recomputes incident edge geometry',
  },
  {
    name: 'rotateNode',
    fields: 'id, rotation',
    does: 'sets rotation angle (degrees) on an unlocked node',
  },
  {
    name: 'move',
    fields: 'ids, dx, dy',
    does: 'moves nodes and groups atomically; attached edges preserve endpoints and update geometry',
  },
  {
    name: 'alignNodes',
    fields: 'ids, alignment',
    does: 'aligns two or more unlocked nodes along left, center, right, top, middle, or bottom edge',
  },
  {
    name: 'distributeNodes',
    fields: 'ids, axis',
    does: 'distributes three or more unlocked nodes evenly along horizontal or vertical axis',
  },
  {
    name: 'connect',
    fields: 'id?, from, to, routing?, label?, startHead?, endHead?, style?, locked?, layerIndex?',
    does: 'creates a validated edge between two existing unlocked nodes',
  },
  {
    name: 'updateEdge',
    fields: 'id, label?, routing?, startHead?, endHead?, style?',
    does: 'updates label, routing, arrowheads, or style on an unlocked edge',
  },
  {
    name: 'disconnect',
    fields: 'edgeIds',
    does: 'removes unlocked edges by id',
  },
  {
    name: 'delete',
    fields: 'ids',
    does: 'deletes nodes, edges, or groups; deleting a node removes incident edges (restored on undo)',
  },
  {
    name: 'group',
    fields: 'id?, memberIds, parentGroupId?, name?, locked?, layerIndex?',
    does: 'creates an acyclic group from existing unlocked nodes and/or groups, cleanly detaching previous parents',
  },
  {
    name: 'ungroup',
    fields: 'groupIds',
    does: 'dissolves unlocked groups without deleting member nodes or edges',
  },
  {
    name: 'lock',
    fields: 'ids',
    does: 'prevents mutating operations on target objects',
  },
  {
    name: 'unlock',
    fields: 'ids',
    does: 'allows mutating operations on target objects',
  },
  {
    name: 'reorder',
    fields: 'ids, to',
    does: 'reorders layer stacking on unlocked targets: front, forward, backward, or back',
  },
] as const;

export type BoardCommandName = (typeof OP_CATALOG)[number]['name'];

export type BoardCommand =
  | {
      readonly op: 'addNode';
      readonly id?: string;
      readonly kind: BoardNodeKind;
      readonly geometry: NodeGeometry;
      readonly text?: string;
      readonly locked?: boolean;
      readonly layerIndex?: number;
      readonly groupId?: string | null;
      readonly style?: BoardNodeStyle;
      readonly meta?: Readonly<Record<string, BoardMetaValue>>;
    }
  | {
      readonly op: 'updateNode';
      readonly id: string;
      readonly text?: string;
      readonly kind?: BoardNodeKind;
      readonly style?: BoardNodeStyle | null;
      readonly meta?: Readonly<Record<string, BoardMetaValue>> | null;
    }
  | {
      readonly op: 'resizeNode';
      readonly id: string;
      readonly width: number;
      readonly height: number;
      readonly x?: number;
      readonly y?: number;
    }
  | {
      readonly op: 'rotateNode';
      readonly id: string;
      readonly rotation: number;
    }
  | {
      readonly op: 'move';
      readonly ids: readonly string[];
      readonly dx: number;
      readonly dy: number;
    }
  | {
      readonly op: 'alignNodes';
      readonly ids: readonly string[];
      readonly alignment: BoardAlignment;
    }
  | {
      readonly op: 'distributeNodes';
      readonly ids: readonly string[];
      readonly axis: BoardDistributionAxis;
    }
  | {
      readonly op: 'connect';
      readonly id?: string;
      readonly from: string;
      readonly to: string;
      readonly routing?: BoardEdgeRouting;
      readonly label?: string;
      readonly startHead?: BoardArrowhead;
      readonly endHead?: BoardArrowhead;
      readonly style?: BoardEdgeStyle;
      readonly locked?: boolean;
      readonly layerIndex?: number;
    }
  | {
      readonly op: 'updateEdge';
      readonly id: string;
      readonly label?: string | null;
      readonly routing?: BoardEdgeRouting;
      readonly startHead?: BoardArrowhead;
      readonly endHead?: BoardArrowhead;
      readonly style?: BoardEdgeStyle | null;
    }
  | {
      readonly op: 'disconnect';
      readonly edgeIds: readonly string[];
    }
  | {
      readonly op: 'delete';
      readonly ids: readonly string[];
    }
  | {
      readonly op: 'group';
      readonly id?: string;
      readonly memberIds: readonly string[];
      readonly parentGroupId?: string | null;
      readonly name?: string;
      readonly locked?: boolean;
      readonly layerIndex?: number;
    }
  | {
      readonly op: 'ungroup';
      readonly groupIds: readonly string[];
    }
  | {
      readonly op: 'lock';
      readonly ids: readonly string[];
    }
  | {
      readonly op: 'unlock';
      readonly ids: readonly string[];
    }
  | {
      readonly op: 'reorder';
      readonly ids: readonly string[];
      readonly to: BoardLayerOrder;
    };

export interface CommandBatch {
  readonly batchId: string;
  readonly expectedVersion: number;
  readonly ops: readonly BoardCommand[];
}

export interface ApplyBatchOptions {
  readonly mode?: 'view' | 'edit';
  readonly limits?: GraphLimits;
  readonly maxBatchOps?: number;
  readonly idFactory?: (prefix: string) => BoardId;
}

export type CommandRejectCode =
  | GraphErrorCode
  | 'READ_ONLY'
  | 'VERSION_CONFLICT'
  | 'LOCKED'
  | 'EMPTY_BATCH'
  | 'BATCH_LIMIT'
  | 'INVALID_OP'
  | 'INVALID_COMMAND_ID'
  | 'EMPTY_HISTORY';

export interface BoardSnapshot {
  readonly nodes: readonly BoardNode[];
  readonly edges: readonly BoardEdge[];
  readonly groups: readonly BoardGroup[];
}

export interface UndoEntry {
  readonly batchId: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly before: BoardSnapshot;
  readonly after: BoardSnapshot;
}

export interface BoardHistory {
  readonly undoStack: readonly UndoEntry[];
  readonly redoStack: readonly UndoEntry[];
  readonly maxDepth: number;
}

export type ApplyBatchResult =
  | {
      readonly status: 'applied';
      readonly applied: true;
      readonly batchId: string;
      readonly board: Board;
      readonly undoEntry: UndoEntry;
      readonly affectedIds: readonly BoardId[];
    }
  | {
      readonly status: 'duplicate';
      readonly applied: false;
      readonly batchId: string;
      readonly board: Board;
      readonly undoEntry: null;
      readonly affectedIds: readonly BoardId[];
    }
  | {
      readonly status: 'rejected';
      readonly applied: false;
      readonly batchId: string;
      readonly board: Board;
      readonly undoEntry: null;
      readonly code: CommandRejectCode;
      readonly message: string;
      readonly failedOpIndex?: number;
    };

export type UndoBatchResult =
  | {
      readonly status: 'undone';
      readonly applied: true;
      readonly board: Board;
      readonly restoredFromVersion: number;
    }
  | {
      readonly status: 'duplicate';
      readonly applied: false;
      readonly board: Board;
    }
  | {
      readonly status: 'rejected';
      readonly applied: false;
      readonly board: Board;
      readonly code: CommandRejectCode;
      readonly message: string;
    };

export type HistoryStepResult =
  | {
      readonly status: 'undone' | 'redone';
      readonly applied: true;
      readonly board: Board;
      readonly history: BoardHistory;
      readonly entry: UndoEntry;
    }
  | {
      readonly status: 'duplicate';
      readonly applied: false;
      readonly board: Board;
      readonly history: BoardHistory;
    }
  | {
      readonly status: 'rejected';
      readonly applied: false;
      readonly board: Board;
      readonly history: BoardHistory;
      readonly code: CommandRejectCode;
      readonly message: string;
    };

class CommandFailure extends Error {
  readonly code: CommandRejectCode;
  constructor(code: CommandRejectCode, message: string) {
    super(message);
    this.name = 'CommandFailure';
    this.code = code;
  }
}

function cloneSnapshot(board: Board): BoardSnapshot {
  return {
    nodes: board.nodes.map(cloneNode),
    edges: board.edges.map(cloneEdge),
    groups: board.groups.map(cloneGroup),
  };
}

function appendCommandId(
  existing: readonly string[],
  commandId: string,
  maxWindow: number,
): readonly string[] {
  const next = [...existing, commandId];
  return next.length > maxWindow ? next.slice(next.length - maxWindow) : next;
}

function hasCommandId(existing: readonly string[], commandId: string): boolean {
  return new Set(existing).has(commandId);
}

function validateCommandId(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || raw.length > maxLen) return null;
  return raw;
}

function reorderItems<T extends { readonly id: BoardId; readonly layerIndex: number }>(
  items: readonly T[],
  targetIds: ReadonlySet<BoardId>,
  to: BoardLayerOrder,
): readonly T[] {
  const sorted = [...items].sort((a, b) => a.layerIndex - b.layerIndex);
  const picked = sorted.filter((item) => targetIds.has(item.id));
  const rest = sorted.filter((item) => !targetIds.has(item.id));
  if (picked.length === 0 || rest.length === 0) {
    return items;
  }
  let next: T[];
  if (to === 'front') {
    next = [...rest, ...picked];
  } else if (to === 'back') {
    next = [...picked, ...rest];
  } else {
    next = [...sorted];
    const step = to === 'forward' ? 1 : -1;
    const indices =
      step > 0
        ? Array.from({ length: next.length }, (_, idx) => next.length - 1 - idx)
        : Array.from({ length: next.length }, (_, idx) => idx);
    for (const idx of indices) {
      const swap = idx + step;
      if (
        !targetIds.has(next[idx].id) ||
        swap < 0 ||
        swap >= next.length ||
        targetIds.has(next[swap].id)
      ) {
        continue;
      }
      const tmp = next[idx];
      next[idx] = next[swap];
      next[swap] = tmp;
    }
  }
  return next.map((item, idx) => ({ ...item, layerIndex: idx }));
}

function expandTargetEntities(
  board: Board,
  rawIds: readonly string[],
): {
  nodeIds: Set<BoardId>;
  groupIds: Set<BoardId>;
  edgeIds: Set<BoardId>;
} {
  const nodesById = new Map(board.nodes.map((node) => [node.id, node]));
  const groupsById = new Map(board.groups.map((group) => [group.id, group]));
  const edgesById = new Map(board.edges.map((edge) => [edge.id, edge]));

  const nodeIds = new Set<BoardId>();
  const groupIds = new Set<BoardId>();
  const edgeIds = new Set<BoardId>();

  for (const rawId of rawIds) {
    const id = assertOpaqueId(rawId, 'targetId');
    if (nodesById.has(id)) {
      nodeIds.add(id);
    } else if (groupsById.has(id)) {
      const expanded = resolveGroupMembers(board, id);
      for (const gid of expanded.groupIds) groupIds.add(gid);
      for (const nid of expanded.nodeIds) nodeIds.add(nid);
    } else if (edgesById.has(id)) {
      edgeIds.add(id);
    } else {
      throw new CommandFailure('MISSING_REFERENCE', `Object "${id}" does not exist`);
    }
  }
  return { nodeIds, groupIds, edgeIds };
}

function createAncestorLockChecker(board: Board): (groupId: BoardId | null) => boolean {
  const groupsById = new Map(board.groups.map((group) => [group.id, group]));
  return (groupId: BoardId | null): boolean => {
    const seen = new Set<BoardId>();
    let current = groupId;
    while (current !== null) {
      if (seen.has(current)) break;
      seen.add(current);
      const group = groupsById.get(current);
      if (!group) break;
      if (group.locked) return true;
      current = group.parentGroupId;
    }
    return false;
  };
}

function assertNotLocked(
  board: Board,
  nodeIds: ReadonlySet<BoardId>,
  groupIds: ReadonlySet<BoardId>,
  edgeIds: ReadonlySet<BoardId>,
): void {
  const ancestorLocked = createAncestorLockChecker(board);

  for (const group of board.groups) {
    if (groupIds.has(group.id) && (group.locked || ancestorLocked(group.parentGroupId))) {
      throw new CommandFailure('LOCKED', `Group "${group.id}" is locked`);
    }
  }
  for (const node of board.nodes) {
    if (nodeIds.has(node.id) && (node.locked || ancestorLocked(node.groupId))) {
      throw new CommandFailure('LOCKED', `Node "${node.id}" is locked`);
    }
  }
  for (const edge of board.edges) {
    if (edgeIds.has(edge.id) && edge.locked) {
      throw new CommandFailure('LOCKED', `Edge "${edge.id}" is locked`);
    }
  }
}

function applySingleOp(
  current: Board,
  op: BoardCommand,
  idFactory: (prefix: string) => BoardId,
  affected: Set<BoardId>,
  limits: GraphLimits,
): Board {
  if (!op || typeof op !== 'object') {
    throw new CommandFailure('INVALID_OP', 'Operation must be an object');
  }

  switch (op.op) {
    case 'addNode': {
      if (!isValidNodeKind(op.kind)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported node kind "${String(op.kind)}"`);
      }
      const id = op.id !== undefined ? assertOpaqueId(op.id, 'nodeId') : idFactory('node');
      const groupId =
        op.groupId !== undefined && op.groupId !== null
          ? assertOpaqueId(op.groupId, 'groupId')
          : null;
      if (groupId !== null) {
        const targetGroup = current.groups.find((g) => g.id === groupId);
        if (!targetGroup) {
          throw new CommandFailure('MISSING_REFERENCE', `Group "${groupId}" does not exist`);
        }
        assertNotLocked(current, new Set(), new Set([groupId]), new Set());
      }
      const maxLayer = current.nodes.reduce((max, n) => Math.max(max, n.layerIndex), -1);
      const node: BoardNode = {
        id,
        kind: op.kind,
        geometry: { ...op.geometry },
        text: op.text ?? '',
        locked: op.locked ?? false,
        layerIndex: op.layerIndex ?? maxLayer + 1,
        groupId,
        ...(op.style ? { style: cloneNodeStyle(op.style) } : {}),
        ...(op.meta ? { meta: cloneMeta(op.meta) } : {}),
      };
      const nextGroups = groupId
        ? current.groups.map((group) =>
            group.id === groupId ? { ...group, memberIds: [...group.memberIds, id] } : group,
          )
        : current.groups;
      affected.add(id);
      return {
        ...current,
        nodes: [...current.nodes, node],
        groups: nextGroups,
      };
    }

    case 'updateNode': {
      const id = assertOpaqueId(op.id, 'nodeId');
      const existing = current.nodes.find((n) => n.id === id);
      if (!existing) {
        throw new CommandFailure('MISSING_REFERENCE', `Node "${id}" does not exist`);
      }
      assertNotLocked(current, new Set([id]), new Set(), new Set());
      if (op.kind !== undefined && !isValidNodeKind(op.kind)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported node kind "${String(op.kind)}"`);
      }
      const nextNodes = current.nodes.map((node) => {
        if (node.id !== id) return node;
        const nextStyle =
          op.style === undefined
            ? node.style
            : op.style === null
              ? undefined
              : cloneNodeStyle({ ...(node.style ?? {}), ...op.style });
        const nextMeta =
          op.meta === undefined
            ? node.meta
            : op.meta === null
              ? undefined
              : cloneMeta({ ...(node.meta ?? {}), ...op.meta });
        const updated: BoardNode = {
          id: node.id,
          kind: op.kind ?? node.kind,
          geometry: { ...node.geometry },
          text: op.text !== undefined ? op.text : node.text,
          locked: node.locked,
          layerIndex: node.layerIndex,
          groupId: node.groupId,
          ...(nextStyle ? { style: nextStyle } : {}),
          ...(nextMeta ? { meta: nextMeta } : {}),
        };
        return updated;
      });
      affected.add(id);
      return { ...current, nodes: nextNodes };
    }

    case 'resizeNode': {
      const id = assertOpaqueId(op.id, 'nodeId');
      if (
        !Number.isFinite(op.width) ||
        !Number.isFinite(op.height) ||
        op.width < 0 ||
        op.height < 0 ||
        (op.x !== undefined && !Number.isFinite(op.x)) ||
        (op.y !== undefined && !Number.isFinite(op.y))
      ) {
        throw new CommandFailure('INVALID_GEOMETRY', 'Resize dimensions must be finite and non-negative');
      }
      const existing = current.nodes.find((n) => n.id === id);
      if (!existing) {
        throw new CommandFailure('MISSING_REFERENCE', `Node "${id}" does not exist`);
      }
      assertNotLocked(current, new Set([id]), new Set(), new Set());
      const nextNodes = current.nodes.map((node) =>
        node.id === id
          ? {
              ...node,
              geometry: {
                ...node.geometry,
                x: op.x ?? node.geometry.x,
                y: op.y ?? node.geometry.y,
                width: op.width,
                height: op.height,
              },
            }
          : node,
      );
      const nodesById = new Map(nextNodes.map((n) => [n.id, n]));
      const movedSet = new Set<BoardId>([id]);
      const nextEdges = current.edges.map((edge) => recomputeEdgePoints(nodesById, edge, movedSet));
      affected.add(id);
      return { ...current, nodes: nextNodes, edges: nextEdges };
    }

    case 'rotateNode': {
      const id = assertOpaqueId(op.id, 'nodeId');
      if (!Number.isFinite(op.rotation)) {
        throw new CommandFailure('INVALID_GEOMETRY', 'Rotation angle must be finite');
      }
      const existing = current.nodes.find((n) => n.id === id);
      if (!existing) {
        throw new CommandFailure('MISSING_REFERENCE', `Node "${id}" does not exist`);
      }
      assertNotLocked(current, new Set([id]), new Set(), new Set());
      const normalized = ((op.rotation % 360) + 360) % 360;
      const nextNodes = current.nodes.map((node) =>
        node.id === id
          ? {
              ...node,
              geometry: {
                ...node.geometry,
                rotation: normalized,
              },
            }
          : node,
      );
      affected.add(id);
      return { ...current, nodes: nextNodes };
    }

    case 'move': {
      if (!Number.isFinite(op.dx) || !Number.isFinite(op.dy)) {
        throw new CommandFailure('INVALID_GEOMETRY', 'Move offset (dx, dy) must be finite');
      }
      if (!Array.isArray(op.ids) || op.ids.length === 0) {
        throw new CommandFailure('INVALID_OP', 'Move command requires at least one id');
      }
      const { nodeIds, groupIds, edgeIds } = expandTargetEntities(current, op.ids);
      if (edgeIds.size > 0 && nodeIds.size === 0 && groupIds.size === 0) {
        throw new CommandFailure('INVALID_OP', 'Attached edges follow their nodes and cannot be moved directly');
      }
      assertNotLocked(current, nodeIds, groupIds, new Set());

      const nextNodes = current.nodes.map((node) =>
        nodeIds.has(node.id)
          ? {
              ...node,
              geometry: {
                ...node.geometry,
                x: node.geometry.x + op.dx,
                y: node.geometry.y + op.dy,
              },
            }
          : node,
      );
      const nodesById = new Map(nextNodes.map((node) => [node.id, node]));
      const nextEdges = current.edges.map((edge) => recomputeEdgePoints(nodesById, edge, nodeIds));

      for (const nid of nodeIds) affected.add(nid);
      for (const gid of groupIds) affected.add(gid);
      return {
        ...current,
        nodes: nextNodes,
        edges: nextEdges,
      };
    }

    case 'alignNodes': {
      if (!isValidAlignment(op.alignment)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported alignment "${String(op.alignment)}"`);
      }
      if (!Array.isArray(op.ids) || op.ids.length < 2) {
        throw new CommandFailure('INVALID_OP', 'alignNodes requires at least two node ids');
      }
      const nodesById = new Map(current.nodes.map((n) => [n.id, n]));
      const targetIds = new Set<BoardId>();
      const targets: BoardNode[] = [];
      for (const rawId of op.ids) {
        const id = assertOpaqueId(rawId, 'nodeId');
        const node = nodesById.get(id);
        if (!node) {
          throw new CommandFailure('MISSING_REFERENCE', `Node "${id}" does not exist`);
        }
        if (!targetIds.has(id)) {
          targetIds.add(id);
          targets.push(node);
        }
      }
      if (targets.length < 2) {
        throw new CommandFailure('INVALID_OP', 'alignNodes requires at least two distinct nodes');
      }
      assertNotLocked(current, targetIds, new Set(), new Set());

      const minX = Math.min(...targets.map((n) => n.geometry.x));
      const maxX = Math.max(...targets.map((n) => n.geometry.x + n.geometry.width));
      const centerX = (minX + maxX) / 2;
      const minY = Math.min(...targets.map((n) => n.geometry.y));
      const maxY = Math.max(...targets.map((n) => n.geometry.y + n.geometry.height));
      const middleY = (minY + maxY) / 2;

      const nextNodes = current.nodes.map((node) => {
        if (!targetIds.has(node.id)) return node;
        let x = node.geometry.x;
        let y = node.geometry.y;
        switch (op.alignment) {
          case 'left':
            x = minX;
            break;
          case 'center':
            x = centerX - node.geometry.width / 2;
            break;
          case 'right':
            x = maxX - node.geometry.width;
            break;
          case 'top':
            y = minY;
            break;
          case 'middle':
            y = middleY - node.geometry.height / 2;
            break;
          case 'bottom':
            y = maxY - node.geometry.height;
            break;
        }
        return { ...node, geometry: { ...node.geometry, x, y } };
      });
      const updatedById = new Map(nextNodes.map((n) => [n.id, n]));
      const nextEdges = current.edges.map((edge) => recomputeEdgePoints(updatedById, edge, targetIds));
      for (const nid of targetIds) affected.add(nid);
      return { ...current, nodes: nextNodes, edges: nextEdges };
    }

    case 'distributeNodes': {
      if (!isValidDistributionAxis(op.axis)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported distribution axis "${String(op.axis)}"`);
      }
      if (!Array.isArray(op.ids) || op.ids.length < 3) {
        throw new CommandFailure('INVALID_OP', 'distributeNodes requires at least three node ids');
      }
      const nodesById = new Map(current.nodes.map((n) => [n.id, n]));
      const targetIds = new Set<BoardId>();
      const targets: BoardNode[] = [];
      for (const rawId of op.ids) {
        const id = assertOpaqueId(rawId, 'nodeId');
        const node = nodesById.get(id);
        if (!node) {
          throw new CommandFailure('MISSING_REFERENCE', `Node "${id}" does not exist`);
        }
        if (!targetIds.has(id)) {
          targetIds.add(id);
          targets.push(node);
        }
      }
      if (targets.length < 3) {
        throw new CommandFailure('INVALID_OP', 'distributeNodes requires at least three distinct nodes');
      }
      assertNotLocked(current, targetIds, new Set(), new Set());

      const sorted = [...targets].sort((a, b) =>
        op.axis === 'horizontal' ? a.geometry.x - b.geometry.x : a.geometry.y - b.geometry.y,
      );
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const positions = new Map<BoardId, number>();

      if (op.axis === 'horizontal') {
        const totalSpan = last.geometry.x + last.geometry.width - first.geometry.x;
        const totalWidths = sorted.reduce((sum, n) => sum + n.geometry.width, 0);
        const gap = (totalSpan - totalWidths) / (sorted.length - 1);
        let cursor = first.geometry.x;
        for (const node of sorted) {
          positions.set(node.id, cursor);
          cursor += node.geometry.width + gap;
        }
      } else {
        const totalSpan = last.geometry.y + last.geometry.height - first.geometry.y;
        const totalHeights = sorted.reduce((sum, n) => sum + n.geometry.height, 0);
        const gap = (totalSpan - totalHeights) / (sorted.length - 1);
        let cursor = first.geometry.y;
        for (const node of sorted) {
          positions.set(node.id, cursor);
          cursor += node.geometry.height + gap;
        }
      }

      const nextNodes = current.nodes.map((node) => {
        const nextCoord = positions.get(node.id);
        if (nextCoord === undefined) return node;
        return {
          ...node,
          geometry:
            op.axis === 'horizontal'
              ? { ...node.geometry, x: nextCoord }
              : { ...node.geometry, y: nextCoord },
        };
      });
      const updatedById = new Map(nextNodes.map((n) => [n.id, n]));
      const nextEdges = current.edges.map((edge) => recomputeEdgePoints(updatedById, edge, targetIds));
      for (const nid of targetIds) affected.add(nid);
      return { ...current, nodes: nextNodes, edges: nextEdges };
    }

    case 'connect': {
      const id = op.id !== undefined ? assertOpaqueId(op.id, 'edgeId') : idFactory('edge');
      const from = assertOpaqueId(op.from, 'from');
      const to = assertOpaqueId(op.to, 'to');
      if (op.routing !== undefined && !isValidEdgeRouting(op.routing)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported edge routing "${String(op.routing)}"`);
      }
      if (op.startHead !== undefined && !isValidArrowhead(op.startHead)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported startHead "${String(op.startHead)}"`);
      }
      if (op.endHead !== undefined && !isValidArrowhead(op.endHead)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported endHead "${String(op.endHead)}"`);
      }
      const nodesById = new Map(current.nodes.map((node) => [node.id, node]));
      if (nodesById.has(from) && nodesById.has(to)) {
        assertNotLocked(current, new Set([from, to]), new Set(), new Set());
      }
      const maxLayer = current.edges.reduce((max, e) => Math.max(max, e.layerIndex), -1);
      const draft: BoardEdge = {
        id,
        from,
        to,
        routing: op.routing ?? 'straight',
        ...(op.label !== undefined ? { label: op.label } : {}),
        ...(op.startHead !== undefined ? { startHead: op.startHead } : {}),
        ...(op.endHead !== undefined ? { endHead: op.endHead } : {}),
        ...(op.style ? { style: cloneEdgeStyle(op.style) } : {}),
        locked: op.locked ?? false,
        layerIndex: op.layerIndex ?? maxLayer + 1,
        points: [],
      };
      const edge = recomputeEdgePoints(nodesById, draft);
      affected.add(id);
      return {
        ...current,
        edges: [...current.edges, edge],
      };
    }

    case 'updateEdge': {
      const id = assertOpaqueId(op.id, 'edgeId');
      const existing = current.edges.find((e) => e.id === id);
      if (!existing) {
        throw new CommandFailure('MISSING_REFERENCE', `Edge "${id}" does not exist`);
      }
      assertNotLocked(current, new Set(), new Set(), new Set([id]));
      if (op.routing !== undefined && !isValidEdgeRouting(op.routing)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported edge routing "${String(op.routing)}"`);
      }
      if (op.startHead !== undefined && !isValidArrowhead(op.startHead)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported startHead "${String(op.startHead)}"`);
      }
      if (op.endHead !== undefined && !isValidArrowhead(op.endHead)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported endHead "${String(op.endHead)}"`);
      }
      const nodesById = new Map(current.nodes.map((n) => [n.id, n]));
      const nextEdges = current.edges.map((edge) => {
        if (edge.id !== id) return edge;
        const nextLabel =
          op.label === undefined ? edge.label : op.label === null ? undefined : op.label;
        const nextStyle =
          op.style === undefined
            ? edge.style
            : op.style === null
              ? undefined
              : cloneEdgeStyle({ ...(edge.style ?? {}), ...op.style });
        const updated: BoardEdge = {
          id: edge.id,
          from: edge.from,
          to: edge.to,
          routing: op.routing ?? edge.routing,
          ...(nextLabel !== undefined ? { label: nextLabel } : {}),
          ...(op.startHead !== undefined
            ? { startHead: op.startHead }
            : edge.startHead !== undefined
              ? { startHead: edge.startHead }
              : {}),
          ...(op.endHead !== undefined
            ? { endHead: op.endHead }
            : edge.endHead !== undefined
              ? { endHead: edge.endHead }
              : {}),
          ...(nextStyle ? { style: nextStyle } : {}),
          locked: edge.locked,
          layerIndex: edge.layerIndex,
          points: edge.points.map((pt) => ({ ...pt })),
        };
        return op.routing !== undefined ? recomputeEdgePoints(nodesById, updated) : updated;
      });
      affected.add(id);
      return { ...current, edges: nextEdges };
    }

    case 'disconnect': {
      if (!Array.isArray(op.edgeIds) || op.edgeIds.length === 0) {
        throw new CommandFailure('INVALID_OP', 'Disconnect requires at least one edgeId');
      }
      const edgesById = new Map(current.edges.map((edge) => [edge.id, edge]));
      const removeIds = new Set<BoardId>();
      for (const rawId of op.edgeIds) {
        const edgeId = assertOpaqueId(rawId, 'edgeId');
        const edge = edgesById.get(edgeId);
        if (!edge) {
          throw new CommandFailure('MISSING_REFERENCE', `Edge "${edgeId}" does not exist`);
        }
        if (edge.locked) {
          throw new CommandFailure('LOCKED', `Edge "${edgeId}" is locked`);
        }
        removeIds.add(edgeId);
        affected.add(edgeId);
      }
      return {
        ...current,
        edges: current.edges.filter((edge) => !removeIds.has(edge.id)),
      };
    }

    case 'delete': {
      if (!Array.isArray(op.ids) || op.ids.length === 0) {
        throw new CommandFailure('INVALID_OP', 'Delete command requires at least one id');
      }
      const { nodeIds, groupIds, edgeIds } = expandTargetEntities(current, op.ids);
      assertNotLocked(current, nodeIds, groupIds, edgeIds);

      // Remove incident edges for any deleted node (restored atomically on undo).
      const incidentEdgeIds = new Set(edgeIds);
      for (const edge of current.edges) {
        if (nodeIds.has(edge.from) || nodeIds.has(edge.to)) {
          if (edge.locked) {
            throw new CommandFailure('LOCKED', `Incident edge "${edge.id}" is locked`);
          }
          incidentEdgeIds.add(edge.id);
        }
      }

      const nextNodes = current.nodes
        .filter((node) => !nodeIds.has(node.id))
        .map((node) =>
          node.groupId !== null && groupIds.has(node.groupId) ? { ...node, groupId: null } : node,
        );
      const nextEdges = current.edges.filter((edge) => !incidentEdgeIds.has(edge.id));
      const nextGroups = current.groups
        .filter((group) => !groupIds.has(group.id))
        .map((group) => ({
          ...group,
          memberIds: group.memberIds.filter((mid) => !nodeIds.has(mid) && !groupIds.has(mid)),
          parentGroupId:
            group.parentGroupId !== null && groupIds.has(group.parentGroupId)
              ? null
              : group.parentGroupId,
        }));

      for (const nid of nodeIds) affected.add(nid);
      for (const gid of groupIds) affected.add(gid);
      for (const eid of incidentEdgeIds) affected.add(eid);

      return {
        ...current,
        nodes: nextNodes,
        edges: nextEdges,
        groups: nextGroups,
      };
    }

    case 'group': {
      if (!Array.isArray(op.memberIds) || op.memberIds.length === 0) {
        throw new CommandFailure('INVALID_OP', 'Group requires at least one memberId');
      }
      const id = op.id !== undefined ? assertOpaqueId(op.id, 'groupId') : idFactory('grp');
      const memberIds = op.memberIds.map((mid) => assertOpaqueId(mid, 'memberId'));
      const parentGroupId =
        op.parentGroupId !== undefined && op.parentGroupId !== null
          ? assertOpaqueId(op.parentGroupId, 'parentGroupId')
          : null;
      const memberSet = new Set(memberIds);
      if (memberSet.has(id)) {
        throw new BoardGraphError('GROUP_CYCLE', `Group "${id}" cannot contain itself`, {
          groupId: id,
          cycle: [id, id],
        });
      }

      // Enforce locks on all members, any previous parent groups being detached, and target parentGroupId.
      const nodesById = new Map(current.nodes.map((n) => [n.id, n]));
      const groupsById = new Map(current.groups.map((g) => [g.id, g]));
      const checkNodeIds = new Set<BoardId>();
      const checkGroupIds = new Set<BoardId>();

      if (parentGroupId !== null) {
        if (!groupsById.has(parentGroupId)) {
          throw new CommandFailure('MISSING_REFERENCE', `Parent group "${parentGroupId}" does not exist`);
        }
        checkGroupIds.add(parentGroupId);
      }

      for (const mid of memberIds) {
        const node = nodesById.get(mid);
        if (node) {
          checkNodeIds.add(mid);
          if (node.groupId !== null) checkGroupIds.add(node.groupId);
          continue;
        }
        const grp = groupsById.get(mid);
        if (grp) {
          checkGroupIds.add(mid);
          if (grp.parentGroupId !== null) checkGroupIds.add(grp.parentGroupId);
          continue;
        }
        throw new CommandFailure('MISSING_REFERENCE', `Member "${mid}" does not exist`);
      }
      assertNotLocked(current, checkNodeIds, checkGroupIds, new Set());

      const maxLayer = current.groups.reduce((max, g) => Math.max(max, g.layerIndex), -1);
      const newGroup: BoardGroup = {
        id,
        memberIds,
        parentGroupId,
        locked: op.locked ?? false,
        layerIndex: op.layerIndex ?? maxLayer + 1,
        ...(op.name !== undefined ? { name: op.name } : {}),
      };

      const nextNodes = current.nodes.map((node) =>
        memberSet.has(node.id) ? { ...node, groupId: id } : node,
      );
      // Detach moved members from any previous owner group before wiring into the new group.
      const nextGroups = current.groups.map((group) => {
        let updatedMemberIds = group.memberIds.filter((mid) => !memberSet.has(mid));
        let updatedParentGroupId = group.parentGroupId;
        if (memberSet.has(group.id)) {
          updatedParentGroupId = id;
        }
        if (parentGroupId !== null && group.id === parentGroupId && !updatedMemberIds.includes(id)) {
          updatedMemberIds = [...updatedMemberIds, id];
        }
        return {
          ...group,
          memberIds: updatedMemberIds,
          parentGroupId: updatedParentGroupId,
        };
      });

      const candidate: Board = {
        ...current,
        nodes: nextNodes,
        groups: [...nextGroups, newGroup],
      };
      validateGraph(candidate, limits);
      affected.add(id);
      for (const mid of memberIds) affected.add(mid);
      return candidate;
    }

    case 'ungroup': {
      if (!Array.isArray(op.groupIds) || op.groupIds.length === 0) {
        throw new CommandFailure('INVALID_OP', 'Ungroup requires at least one groupId');
      }
      const groupsById = new Map(current.groups.map((group) => [group.id, group]));
      const dissolve = new Set<BoardId>();
      for (const rawId of op.groupIds) {
        const gid = assertOpaqueId(rawId, 'groupId');
        const group = groupsById.get(gid);
        if (!group) {
          throw new CommandFailure('MISSING_REFERENCE', `Group "${gid}" does not exist`);
        }
        dissolve.add(gid);
        affected.add(gid);
      }
      // Checks both group.locked AND ancestorLocked(group.parentGroupId).
      assertNotLocked(current, new Set(), dissolve, new Set());

      const nextNodes = current.nodes.map((node) =>
        node.groupId !== null && dissolve.has(node.groupId) ? { ...node, groupId: null } : node,
      );
      const nextGroups = current.groups
        .filter((group) => !dissolve.has(group.id))
        .map((group) => ({
          ...group,
          memberIds: group.memberIds.filter((mid) => !dissolve.has(mid)),
          parentGroupId:
            group.parentGroupId !== null && dissolve.has(group.parentGroupId)
              ? null
              : group.parentGroupId,
        }));

      return {
        ...current,
        nodes: nextNodes,
        groups: nextGroups,
      };
    }

    case 'lock':
    case 'unlock': {
      if (!Array.isArray(op.ids) || op.ids.length === 0) {
        throw new CommandFailure('INVALID_OP', `${op.op} command requires at least one id`);
      }
      const targetLock = op.op === 'lock';
      const nodesById = new Map(current.nodes.map((node) => [node.id, node]));
      const groupsById = new Map(current.groups.map((group) => [group.id, group]));
      const edgesById = new Map(current.edges.map((edge) => [edge.id, edge]));

      const targetNodes = new Set<BoardId>();
      const targetGroups = new Set<BoardId>();
      const targetEdges = new Set<BoardId>();

      for (const rawId of op.ids) {
        const id = assertOpaqueId(rawId, 'targetId');
        if (nodesById.has(id)) {
          targetNodes.add(id);
        } else if (groupsById.has(id)) {
          targetGroups.add(id);
          const expanded = resolveGroupMembers(current, id);
          for (const gid of expanded.groupIds) targetGroups.add(gid);
          for (const nid of expanded.nodeIds) targetNodes.add(nid);
        } else if (edgesById.has(id)) {
          targetEdges.add(id);
        } else {
          throw new CommandFailure('MISSING_REFERENCE', `Object "${id}" does not exist`);
        }
        affected.add(id);
      }

      return {
        ...current,
        nodes: current.nodes.map((node) =>
          targetNodes.has(node.id) ? { ...node, locked: targetLock } : node,
        ),
        edges: current.edges.map((edge) =>
          targetEdges.has(edge.id) ? { ...edge, locked: targetLock } : edge,
        ),
        groups: current.groups.map((group) =>
          targetGroups.has(group.id) ? { ...group, locked: targetLock } : group,
        ),
      };
    }

    case 'reorder': {
      if (!Array.isArray(op.ids) || op.ids.length === 0) {
        throw new CommandFailure('INVALID_OP', 'Reorder command requires at least one id');
      }
      if (!isValidLayerOrder(op.to)) {
        throw new CommandFailure('INVALID_ENUM', `Unsupported reorder direction "${String(op.to)}"`);
      }
      const nodesById = new Map(current.nodes.map((node) => [node.id, node]));
      const edgesById = new Map(current.edges.map((edge) => [edge.id, edge]));
      const groupsById = new Map(current.groups.map((group) => [group.id, group]));

      const nodeIds = new Set<BoardId>();
      const edgeIds = new Set<BoardId>();
      const groupIds = new Set<BoardId>();

      for (const rawId of op.ids) {
        const id = assertOpaqueId(rawId, 'targetId');
        if (nodesById.has(id)) nodeIds.add(id);
        else if (edgesById.has(id)) edgeIds.add(id);
        else if (groupsById.has(id)) groupIds.add(id);
        else throw new CommandFailure('MISSING_REFERENCE', `Object "${id}" does not exist`);
        affected.add(id);
      }

      assertNotLocked(current, nodeIds, groupIds, edgeIds);

      return {
        ...current,
        nodes: nodeIds.size > 0 ? reorderItems(current.nodes, nodeIds, op.to) : current.nodes,
        edges: edgeIds.size > 0 ? reorderItems(current.edges, edgeIds, op.to) : current.edges,
        groups: groupIds.size > 0 ? reorderItems(current.groups, groupIds, op.to) : current.groups,
      };
    }

    default:
      throw new CommandFailure('INVALID_OP', 'Unsupported command op');
  }
}

export function applyBatch(
  board: Board,
  batch: CommandBatch,
  options: ApplyBatchOptions = {},
): ApplyBatchResult {
  const limits = options.limits ?? DEFAULT_GRAPH_LIMITS;
  const maxBatchIdLen = limits.maxBatchIdLength ?? DEFAULT_GRAPH_LIMITS.maxBatchIdLength;
  const maxCommandWindow = limits.maxAppliedCommandIds ?? DEFAULT_GRAPH_LIMITS.maxAppliedCommandIds;

  const validBatchId = validateCommandId(batch.batchId, maxBatchIdLen);
  if (validBatchId === null) {
    return {
      status: 'rejected',
      applied: false,
      batchId: typeof batch.batchId === 'string' ? batch.batchId.slice(0, 64) : '',
      board,
      undoEntry: null,
      code: 'INVALID_COMMAND_ID',
      message: `Command batchId must be a non-empty string up to ${maxBatchIdLen} characters`,
    };
  }

  // Idempotency: repeating an already-committed batchId must NEVER re-apply offsets or bump version.
  if (hasCommandId(board.appliedCommandIds, validBatchId)) {
    return {
      status: 'duplicate',
      applied: false,
      batchId: validBatchId,
      board,
      undoEntry: null,
      affectedIds: [],
    };
  }

  if (options.mode === 'view') {
    return {
      status: 'rejected',
      applied: false,
      batchId: validBatchId,
      board,
      undoEntry: null,
      code: 'READ_ONLY',
      message: 'Write commands are disabled in read-only / rollback mode',
    };
  }

  if (batch.expectedVersion !== board.version) {
    return {
      status: 'rejected',
      applied: false,
      batchId: validBatchId,
      board,
      undoEntry: null,
      code: 'VERSION_CONFLICT',
      message: `Expected version ${batch.expectedVersion}, actual version is ${board.version}`,
    };
  }

  if (!Array.isArray(batch.ops) || batch.ops.length === 0) {
    return {
      status: 'rejected',
      applied: false,
      batchId: validBatchId,
      board,
      undoEntry: null,
      code: 'EMPTY_BATCH',
      message: 'Command batch must contain at least one operation',
    };
  }

  const maxOps = options.maxBatchOps ?? MAX_BATCH_OPS;
  if (batch.ops.length > maxOps) {
    return {
      status: 'rejected',
      applied: false,
      batchId: validBatchId,
      board,
      undoEntry: null,
      code: 'BATCH_LIMIT',
      message: `Batch size ${batch.ops.length} exceeds limit ${maxOps}`,
    };
  }

  const idFactory = options.idFactory ?? createOpaqueId;
  const before = cloneSnapshot(board);
  const affected = new Set<BoardId>();

  let working: Board = {
    ...board,
    nodes: before.nodes.map(cloneNode),
    edges: before.edges.map(cloneEdge),
    groups: before.groups.map(cloneGroup),
    appliedCommandIds: [...board.appliedCommandIds],
  };

  for (let i = 0; i < batch.ops.length; i++) {
    try {
      working = applySingleOp(working, batch.ops[i], idFactory, affected, limits);
    } catch (error) {
      if (error instanceof BoardGraphError || error instanceof CommandFailure) {
        return {
          status: 'rejected',
          applied: false,
          batchId: validBatchId,
          board,
          undoEntry: null,
          code: error.code,
          message: error.message,
          failedOpIndex: i,
        };
      }
      throw error;
    }
  }

  try {
    validateGraph(working, limits);
  } catch (error) {
    if (error instanceof BoardGraphError) {
      return {
        status: 'rejected',
        applied: false,
        batchId: validBatchId,
        board,
        undoEntry: null,
        code: error.code,
        message: error.message,
      };
    }
    throw error;
  }

  const nextVersion = board.version + 1;
  const committed: Board = {
    ...working,
    version: nextVersion,
    appliedCommandIds: appendCommandId(board.appliedCommandIds, validBatchId, maxCommandWindow),
  };

  return {
    status: 'applied',
    applied: true,
    batchId: validBatchId,
    board: committed,
    undoEntry: {
      batchId: validBatchId,
      fromVersion: board.version,
      toVersion: nextVersion,
      before,
      after: cloneSnapshot(committed),
    },
    affectedIds: [...affected],
  };
}

function restoreSnapshot(
  board: Board,
  snapshot: BoardSnapshot,
  commandId: string | undefined,
  limits: GraphLimits,
): { ok: true; board: Board } | { ok: false; code: CommandRejectCode; message: string } {
  const maxBatchIdLen = limits.maxBatchIdLength ?? DEFAULT_GRAPH_LIMITS.maxBatchIdLength;
  const maxCommandWindow = limits.maxAppliedCommandIds ?? DEFAULT_GRAPH_LIMITS.maxAppliedCommandIds;

  if (commandId !== undefined && validateCommandId(commandId, maxBatchIdLen) === null) {
    return {
      ok: false,
      code: 'INVALID_COMMAND_ID',
      message: `Undo/redo command id must be a non-empty string up to ${maxBatchIdLen} characters`,
    };
  }

  const restored: Board = {
    ...board,
    version: board.version + 1,
    nodes: snapshot.nodes.map(cloneNode),
    edges: snapshot.edges.map(cloneEdge),
    groups: snapshot.groups.map(cloneGroup),
    appliedCommandIds:
      commandId !== undefined
        ? appendCommandId(board.appliedCommandIds, commandId, maxCommandWindow)
        : [...board.appliedCommandIds],
  };

  try {
    validateGraph(restored, limits);
  } catch (error) {
    if (error instanceof BoardGraphError) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }

  return { ok: true, board: restored };
}

export function undoBatch(
  board: Board,
  undoEntry: UndoEntry,
  expectedVersion: number,
  options: {
    readonly undoCommandId?: string;
    readonly mode?: 'view' | 'edit';
    readonly limits?: GraphLimits;
    readonly strictToVersion?: boolean;
  } = {},
): UndoBatchResult {
  if (options.undoCommandId !== undefined && hasCommandId(board.appliedCommandIds, options.undoCommandId)) {
    return {
      status: 'duplicate',
      applied: false,
      board,
    };
  }

  if (options.mode === 'view') {
    return {
      status: 'rejected',
      applied: false,
      board,
      code: 'READ_ONLY',
      message: 'Undo is disabled in read-only / rollback mode',
    };
  }

  if (
    expectedVersion !== board.version ||
    undoEntry.toVersion > board.version ||
    (options.strictToVersion === true && undoEntry.toVersion !== board.version)
  ) {
    return {
      status: 'rejected',
      applied: false,
      board,
      code: 'VERSION_CONFLICT',
      message: `Cannot undo batch "${undoEntry.batchId}" at version ${board.version} (expected ${expectedVersion}, entry committed at ${undoEntry.toVersion})`,
    };
  }

  const limits = options.limits ?? DEFAULT_GRAPH_LIMITS;
  const result = restoreSnapshot(board, undoEntry.before, options.undoCommandId, limits);
  if (!result.ok) {
    return {
      status: 'rejected',
      applied: false,
      board,
      code: result.code,
      message: result.message,
    };
  }

  return {
    status: 'undone',
    applied: true,
    board: result.board,
    restoredFromVersion: undoEntry.fromVersion,
  };
}

export function createHistory(maxDepth = 100): BoardHistory {
  const safeDepth = Number.isInteger(maxDepth) && maxDepth > 0 ? Math.min(maxDepth, 1000) : 100;
  return {
    undoStack: [],
    redoStack: [],
    maxDepth: safeDepth,
  };
}

export function recordUndoEntry(history: BoardHistory, entry: UndoEntry): BoardHistory {
  const nextUndo = [...history.undoStack, entry];
  return {
    undoStack: nextUndo.length > history.maxDepth ? nextUndo.slice(nextUndo.length - history.maxDepth) : nextUndo,
    redoStack: [],
    maxDepth: history.maxDepth,
  };
}

export function undoFromHistory(
  board: Board,
  history: BoardHistory,
  expectedVersion: number,
  options: { readonly undoCommandId?: string; readonly mode?: 'view' | 'edit'; readonly limits?: GraphLimits } = {},
): HistoryStepResult {
  if (options.undoCommandId !== undefined && hasCommandId(board.appliedCommandIds, options.undoCommandId)) {
    return { status: 'duplicate', applied: false, board, history };
  }
  if (options.mode === 'view') {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: 'READ_ONLY',
      message: 'Undo is disabled in read-only / rollback mode',
    };
  }
  if (expectedVersion !== board.version) {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: 'VERSION_CONFLICT',
      message: `Expected version ${expectedVersion}, actual version is ${board.version}`,
    };
  }
  if (history.undoStack.length === 0) {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: 'EMPTY_HISTORY',
      message: 'Nothing to undo',
    };
  }

  const entry = history.undoStack[history.undoStack.length - 1];
  const limits = options.limits ?? DEFAULT_GRAPH_LIMITS;
  const restored = restoreSnapshot(board, entry.before, options.undoCommandId, limits);
  if (!restored.ok) {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: restored.code,
      message: restored.message,
    };
  }

  const nextRedo = [...history.redoStack, entry];
  return {
    status: 'undone',
    applied: true,
    board: restored.board,
    entry,
    history: {
      undoStack: history.undoStack.slice(0, -1),
      redoStack: nextRedo.length > history.maxDepth ? nextRedo.slice(nextRedo.length - history.maxDepth) : nextRedo,
      maxDepth: history.maxDepth,
    },
  };
}

export function redoFromHistory(
  board: Board,
  history: BoardHistory,
  expectedVersion: number,
  options: { readonly redoCommandId?: string; readonly mode?: 'view' | 'edit'; readonly limits?: GraphLimits } = {},
): HistoryStepResult {
  if (options.redoCommandId !== undefined && hasCommandId(board.appliedCommandIds, options.redoCommandId)) {
    return { status: 'duplicate', applied: false, board, history };
  }
  if (options.mode === 'view') {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: 'READ_ONLY',
      message: 'Redo is disabled in read-only / rollback mode',
    };
  }
  if (expectedVersion !== board.version) {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: 'VERSION_CONFLICT',
      message: `Expected version ${expectedVersion}, actual version is ${board.version}`,
    };
  }
  if (history.redoStack.length === 0) {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: 'EMPTY_HISTORY',
      message: 'Nothing to redo',
    };
  }

  const entry = history.redoStack[history.redoStack.length - 1];
  const limits = options.limits ?? DEFAULT_GRAPH_LIMITS;
  const restored = restoreSnapshot(board, entry.after, options.redoCommandId, limits);
  if (!restored.ok) {
    return {
      status: 'rejected',
      applied: false,
      board,
      history,
      code: restored.code,
      message: restored.message,
    };
  }

  const nextUndo = [...history.undoStack, entry];
  return {
    status: 'redone',
    applied: true,
    board: restored.board,
    entry,
    history: {
      undoStack: nextUndo.length > history.maxDepth ? nextUndo.slice(nextUndo.length - history.maxDepth) : nextUndo,
      redoStack: history.redoStack.slice(0, -1),
      maxDepth: history.maxDepth,
    },
  };
}
