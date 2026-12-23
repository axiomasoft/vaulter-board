import {
  assertOpaqueId,
  BoardGraphError,
  createOpaqueId,
  DEFAULT_GRAPH_LIMITS,
  recomputeEdgePoints,
  resolveGroupMembers,
  validateGraph,
  type Board,
  type BoardEdge,
  type BoardEdgeRouting,
  type BoardGroup,
  type BoardId,
  type BoardLayerOrder,
  type BoardNode,
  type BoardNodeKind,
  type GraphErrorCode,
  type GraphLimits,
  type NodeGeometry,
} from './graph.ts';

export const MAX_BATCH_OPS = 200;

export const OP_CATALOG = [
  {
    name: 'addNode',
    fields: 'id?, kind, geometry, text?, locked?, layerIndex?, groupId?, meta?',
    does: 'adds a new node with an opaque id',
  },
  {
    name: 'move',
    fields: 'ids, dx, dy',
    does: 'moves nodes and groups atomically; attached edges preserve endpoints and update geometry',
  },
  {
    name: 'connect',
    fields: 'id?, from, to, routing?, label?, locked?, layerIndex?',
    does: 'creates a validated edge between two existing nodes',
  },
  {
    name: 'disconnect',
    fields: 'edgeIds',
    does: 'removes edges by id',
  },
  {
    name: 'delete',
    fields: 'ids',
    does: 'deletes nodes, edges, or groups; deleting a node removes incident edges (restored on undo)',
  },
  {
    name: 'group',
    fields: 'id?, memberIds, parentGroupId?, name?, locked?, layerIndex?',
    does: 'creates an acyclic group from existing nodes and/or groups',
  },
  {
    name: 'ungroup',
    fields: 'groupIds',
    does: 'dissolves groups without deleting member nodes or edges',
  },
  {
    name: 'lock',
    fields: 'ids',
    does: 'prevents move or delete operations on target objects',
  },
  {
    name: 'unlock',
    fields: 'ids',
    does: 'allows move or delete operations on target objects',
  },
  {
    name: 'reorder',
    fields: 'ids, to',
    does: 'reorders layer stacking: front, forward, backward, or back',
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
      readonly meta?: Readonly<Record<string, string | number | boolean | null>>;
    }
  | {
      readonly op: 'move';
      readonly ids: readonly string[];
      readonly dx: number;
      readonly dy: number;
    }
  | {
      readonly op: 'connect';
      readonly id?: string;
      readonly from: string;
      readonly to: string;
      readonly routing?: BoardEdgeRouting;
      readonly label?: string;
      readonly locked?: boolean;
      readonly layerIndex?: number;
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
  | 'INVALID_COMMAND_ID';

export interface UndoEntry {
  readonly batchId: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly before: {
    readonly nodes: readonly BoardNode[];
    readonly edges: readonly BoardEdge[];
    readonly groups: readonly BoardGroup[];
  };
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

class CommandFailure extends Error {
  readonly code: CommandRejectCode;
  constructor(code: CommandRejectCode, message: string) {
    super(message);
    this.name = 'CommandFailure';
    this.code = code;
  }
}

function cloneSnapshot(board: Board): UndoEntry['before'] {
  return {
    nodes: board.nodes.map((node) => ({ ...node, geometry: { ...node.geometry } })),
    edges: board.edges.map((edge) => ({ ...edge, points: edge.points.map((pt) => ({ ...pt })) })),
    groups: board.groups.map((group) => ({ ...group, memberIds: [...group.memberIds] })),
  };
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
    const indices = step > 0
      ? Array.from({ length: next.length }, (_, idx) => next.length - 1 - idx)
      : Array.from({ length: next.length }, (_, idx) => idx);
    for (const idx of indices) {
      const swap = idx + step;
      if (!targetIds.has(next[idx].id) || swap < 0 || swap >= next.length || targetIds.has(next[swap].id)) {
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

function assertNotLocked(
  board: Board,
  nodeIds: ReadonlySet<BoardId>,
  groupIds: ReadonlySet<BoardId>,
  edgeIds: ReadonlySet<BoardId>,
): void {
  const groupsById = new Map(board.groups.map((group) => [group.id, group]));
  const ancestorLocked = (groupId: BoardId | null): boolean => {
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
  switch (op.op) {
    case 'addNode': {
      const id = op.id !== undefined ? assertOpaqueId(op.id, 'nodeId') : idFactory('node');
      const maxLayer = current.nodes.reduce((max, n) => Math.max(max, n.layerIndex), -1);
      const node: BoardNode = {
        id,
        kind: op.kind,
        geometry: { ...op.geometry },
        text: op.text ?? '',
        locked: op.locked ?? false,
        layerIndex: op.layerIndex ?? maxLayer + 1,
        groupId: op.groupId !== undefined && op.groupId !== null ? assertOpaqueId(op.groupId, 'groupId') : null,
        ...(op.meta ? { meta: { ...op.meta } } : {}),
      };
      const nextGroups = node.groupId
        ? current.groups.map((group) =>
            group.id === node.groupId
              ? { ...group, memberIds: [...group.memberIds, id] }
              : group,
          )
        : current.groups;
      affected.add(id);
      return {
        ...current,
        nodes: [...current.nodes, node],
        groups: nextGroups,
      };
    }

    case 'move': {
      if (!Number.isFinite(op.dx) || !Number.isFinite(op.dy)) {
        throw new CommandFailure('INVALID_GEOMETRY', 'Move offset (dx, dy) must be finite');
      }
      if (op.ids.length === 0) {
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

    case 'connect': {
      const id = op.id !== undefined ? assertOpaqueId(op.id, 'edgeId') : idFactory('edge');
      const from = assertOpaqueId(op.from, 'from');
      const to = assertOpaqueId(op.to, 'to');
      const nodesById = new Map(current.nodes.map((node) => [node.id, node]));
      const maxLayer = current.edges.reduce((max, e) => Math.max(max, e.layerIndex), -1);
      const draft: BoardEdge = {
        id,
        from,
        to,
        routing: op.routing ?? 'straight',
        ...(op.label !== undefined ? { label: op.label } : {}),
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

    case 'disconnect': {
      if (op.edgeIds.length === 0) {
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
      if (op.ids.length === 0) {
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
      if (op.memberIds.length === 0) {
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
      const nextGroups = current.groups.map((group) => {
        if (memberSet.has(group.id)) {
          return { ...group, parentGroupId: id };
        }
        if (parentGroupId !== null && group.id === parentGroupId) {
          return group.memberIds.includes(id)
            ? group
            : { ...group, memberIds: [...group.memberIds, id] };
        }
        return group;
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
      if (op.groupIds.length === 0) {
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
        if (group.locked) {
          throw new CommandFailure('LOCKED', `Group "${gid}" is locked`);
        }
        dissolve.add(gid);
        affected.add(gid);
      }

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
      if (op.ids.length === 0) {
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
      if (op.ids.length === 0) {
        throw new CommandFailure('INVALID_OP', 'Reorder command requires at least one id');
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

      return {
        ...current,
        nodes: nodeIds.size > 0 ? reorderItems(current.nodes, nodeIds, op.to) : current.nodes,
        edges: edgeIds.size > 0 ? reorderItems(current.edges, edgeIds, op.to) : current.edges,
        groups: groupIds.size > 0 ? reorderItems(current.groups, groupIds, op.to) : current.groups,
      };
    }

    default:
      throw new CommandFailure('INVALID_OP', `Unsupported command op`);
  }
}

export function applyBatch(
  board: Board,
  batch: CommandBatch,
  options: ApplyBatchOptions = {},
): ApplyBatchResult {
  if (typeof batch.batchId !== 'string' || batch.batchId.trim() === '') {
    return {
      status: 'rejected',
      applied: false,
      batchId: String(batch.batchId ?? ''),
      board,
      undoEntry: null,
      code: 'INVALID_COMMAND_ID',
      message: 'Command batchId must be a non-empty string',
    };
  }

  // Idempotency: repeating an already-committed batchId must NEVER re-apply offsets or bump version.
  if (board.appliedCommandIds.includes(batch.batchId)) {
    return {
      status: 'duplicate',
      applied: false,
      batchId: batch.batchId,
      board,
      undoEntry: null,
      affectedIds: [],
    };
  }

  if (options.mode === 'view') {
    return {
      status: 'rejected',
      applied: false,
      batchId: batch.batchId,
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
      batchId: batch.batchId,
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
      batchId: batch.batchId,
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
      batchId: batch.batchId,
      board,
      undoEntry: null,
      code: 'BATCH_LIMIT',
      message: `Batch size ${batch.ops.length} exceeds limit ${maxOps}`,
    };
  }

  const limits = options.limits ?? DEFAULT_GRAPH_LIMITS;
  const idFactory = options.idFactory ?? createOpaqueId;
  const before = cloneSnapshot(board);
  const affected = new Set<BoardId>();

  let working: Board = {
    ...board,
    nodes: [...before.nodes],
    edges: [...before.edges],
    groups: [...before.groups],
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
          batchId: batch.batchId,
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
        batchId: batch.batchId,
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
    appliedCommandIds: [...board.appliedCommandIds, batch.batchId],
  };

  return {
    status: 'applied',
    applied: true,
    batchId: batch.batchId,
    board: committed,
    undoEntry: {
      batchId: batch.batchId,
      fromVersion: board.version,
      toVersion: nextVersion,
      before,
    },
    affectedIds: [...affected],
  };
}

export function undoBatch(
  board: Board,
  undoEntry: UndoEntry,
  expectedVersion: number,
  options: { readonly undoCommandId?: string; readonly mode?: 'view' | 'edit'; readonly limits?: GraphLimits } = {},
): UndoBatchResult {
  if (options.undoCommandId && board.appliedCommandIds.includes(options.undoCommandId)) {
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

  if (expectedVersion !== board.version || undoEntry.toVersion !== board.version) {
    return {
      status: 'rejected',
      applied: false,
      board,
      code: 'VERSION_CONFLICT',
      message: `Cannot undo batch "${undoEntry.batchId}" at version ${board.version} (expected ${expectedVersion}, entry committed at ${undoEntry.toVersion})`,
    };
  }

  const restored: Board = {
    ...board,
    version: board.version + 1,
    nodes: undoEntry.before.nodes.map((node) => ({ ...node, geometry: { ...node.geometry } })),
    edges: undoEntry.before.edges.map((edge) => ({ ...edge, points: edge.points.map((pt) => ({ ...pt })) })),
    groups: undoEntry.before.groups.map((group) => ({ ...group, memberIds: [...group.memberIds] })),
    appliedCommandIds: options.undoCommandId
      ? [...board.appliedCommandIds, options.undoCommandId]
      : [...board.appliedCommandIds],
  };

  validateGraph(restored, options.limits ?? DEFAULT_GRAPH_LIMITS);
  return {
    status: 'undone',
    applied: true,
    board: restored,
    restoredFromVersion: undoEntry.fromVersion,
  };
}
