import { randomUUID } from 'node:crypto';

export type BoardId = string & { readonly __brand: 'BoardId' };

export type BoardNodeKind =
  | 'rectangle'
  | 'roundedRectangle'
  | 'ellipse'
  | 'diamond'
  | 'terminator'
  | 'parallelogram'
  | 'document'
  | 'cylinder'
  | 'hexagon'
  | 'triangle'
  | 'cloud'
  | 'swimlane'
  | 'container'
  | 'note'
  | 'text'
  | 'frame'
  | 'comment'
  | 'image'
  | 'unknown';

export type BoardEdgeRouting = 'straight' | 'elbow' | 'curved';
export type BoardLayerOrder = 'front' | 'forward' | 'backward' | 'back';

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface NodeGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
}

export interface BoardNode {
  readonly id: BoardId;
  readonly kind: BoardNodeKind;
  readonly geometry: NodeGeometry;
  readonly text: string;
  readonly locked: boolean;
  readonly layerIndex: number;
  readonly groupId: BoardId | null;
  readonly meta?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface BoardEdge {
  readonly id: BoardId;
  readonly from: BoardId;
  readonly to: BoardId;
  readonly routing: BoardEdgeRouting;
  readonly label?: string;
  readonly locked: boolean;
  readonly layerIndex: number;
  readonly points: readonly Point[];
}

export interface BoardGroup {
  readonly id: BoardId;
  readonly memberIds: readonly BoardId[];
  readonly parentGroupId: BoardId | null;
  readonly locked: boolean;
  readonly layerIndex: number;
  readonly name?: string;
}

export interface BoardSourceRef {
  readonly kind: 'native' | 'vsdx-import';
  readonly originalByteLength?: number;
  readonly originalSha256?: string;
  readonly pageCount?: number;
  readonly readOnlyOriginal?: boolean;
}

export interface Board {
  readonly id: BoardId;
  readonly version: number;
  readonly nodes: readonly BoardNode[];
  readonly edges: readonly BoardEdge[];
  readonly groups: readonly BoardGroup[];
  readonly appliedCommandIds: readonly string[];
  readonly source?: BoardSourceRef;
}

export interface GraphLimits {
  readonly maxNodes: number;
  readonly maxEdges: number;
  readonly maxGroups: number;
  readonly maxGroupDepth: number;
}

export const DEFAULT_GRAPH_LIMITS: GraphLimits = {
  maxNodes: 5000,
  maxEdges: 10000,
  maxGroups: 1000,
  maxGroupDepth: 32,
};

export type GraphErrorCode =
  | 'INVALID_ID'
  | 'DUPLICATE_ID'
  | 'INVALID_GEOMETRY'
  | 'MISSING_REFERENCE'
  | 'DANGLING_EDGE'
  | 'SELF_LOOP'
  | 'INVALID_ENDPOINT'
  | 'GROUP_CYCLE'
  | 'GROUP_DEPTH_LIMIT'
  | 'DUPLICATE_GROUP_MEMBER'
  | 'CONFLICTING_GROUP_PARENT'
  | 'LIMIT_EXCEEDED';

export class BoardGraphError extends Error {
  readonly code: GraphErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: GraphErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'BoardGraphError';
    this.code = code;
    this.details = details;
  }
}

const VALID_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/;

export function isValidOpaqueId(value: string): value is BoardId {
  return typeof value === 'string' && VALID_ID_RE.test(value);
}

export function assertOpaqueId(value: string, label = 'id'): BoardId {
  if (!isValidOpaqueId(value)) {
    throw new BoardGraphError(
      'INVALID_ID',
      `Invalid opaque ${label}: "${String(value)}"`,
      { label, value },
    );
  }
  return value;
}

export function createOpaqueId(prefix = 'obj'): BoardId {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'obj';
  return assertOpaqueId(`${safePrefix}_${randomUUID()}`, 'generatedId');
}

export function createBoard(options: {
  id?: string;
  nodes?: readonly BoardNode[];
  edges?: readonly BoardEdge[];
  groups?: readonly BoardGroup[];
  version?: number;
  appliedCommandIds?: readonly string[];
  source?: BoardSourceRef;
} = {}): Board {
  const board: Board = {
    id: options.id !== undefined ? assertOpaqueId(options.id, 'boardId') : createOpaqueId('brd'),
    version: options.version ?? 0,
    nodes: options.nodes ? options.nodes.map((node) => ({ ...node, geometry: { ...node.geometry } })) : [],
    edges: options.edges
      ? options.edges.map((edge) => ({ ...edge, points: edge.points.map((pt) => ({ ...pt })) }))
      : [],
    groups: options.groups
      ? options.groups.map((group) => ({ ...group, memberIds: [...group.memberIds] }))
      : [],
    appliedCommandIds: options.appliedCommandIds ? [...options.appliedCommandIds] : [],
    ...(options.source ? { source: { ...options.source } } : {}),
  };
  validateGraph(board);
  return board;
}

export function nodeCenter(geometry: NodeGeometry): Point {
  return {
    x: geometry.x + geometry.width / 2,
    y: geometry.y + geometry.height / 2,
  };
}

export function computeEdgeEndpoints(
  nodesById: ReadonlyMap<BoardId, BoardNode>,
  edge: Pick<BoardEdge, 'from' | 'to'>,
): readonly [Point, Point] | null {
  const fromNode = nodesById.get(edge.from);
  const toNode = nodesById.get(edge.to);
  if (!fromNode || !toNode) return null;
  return [nodeCenter(fromNode.geometry), nodeCenter(toNode.geometry)];
}

export function recomputeEdgePoints(
  nodesById: ReadonlyMap<BoardId, BoardNode>,
  edge: BoardEdge,
  movedNodeIds?: ReadonlySet<BoardId>,
): BoardEdge {
  if (movedNodeIds && !movedNodeIds.has(edge.from) && !movedNodeIds.has(edge.to)) {
    return edge;
  }
  const endpoints = computeEdgeEndpoints(nodesById, edge);
  if (!endpoints) return edge;
  const [start, end] = endpoints;
  if (edge.routing === 'elbow') {
    const midX = (start.x + end.x) / 2;
    return {
      ...edge,
      points: [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end],
    };
  }
  if (edge.routing === 'curved') {
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;
    return {
      ...edge,
      points: [start, { x: midX, y: midY }, end],
    };
  }
  return {
    ...edge,
    points: [start, end],
  };
}

function assertFiniteGeometry(node: BoardNode): void {
  const g = node.geometry;
  if (
    !Number.isFinite(g.x) ||
    !Number.isFinite(g.y) ||
    !Number.isFinite(g.width) ||
    !Number.isFinite(g.height) ||
    !Number.isFinite(g.rotation) ||
    g.width < 0 ||
    g.height < 0
  ) {
    throw new BoardGraphError(
      'INVALID_GEOMETRY',
      `Node "${node.id}" has invalid geometry`,
      { nodeId: node.id, geometry: g },
    );
  }
}

export function validateGraph(
  board: Board,
  limits: GraphLimits = DEFAULT_GRAPH_LIMITS,
): void {
  assertOpaqueId(board.id, 'boardId');

  if (!Number.isInteger(board.version) || board.version < 0) {
    throw new BoardGraphError('INVALID_GEOMETRY', `Invalid board version: ${board.version}`);
  }
  if (board.nodes.length > limits.maxNodes) {
    throw new BoardGraphError('LIMIT_EXCEEDED', `Node count exceeds limit ${limits.maxNodes}`);
  }
  if (board.edges.length > limits.maxEdges) {
    throw new BoardGraphError('LIMIT_EXCEEDED', `Edge count exceeds limit ${limits.maxEdges}`);
  }
  if (board.groups.length > limits.maxGroups) {
    throw new BoardGraphError('LIMIT_EXCEEDED', `Group count exceeds limit ${limits.maxGroups}`);
  }

  const allIds = new Set<string>();
  const registerId = (id: string, kind: string): BoardId => {
    const valid = assertOpaqueId(id, `${kind}Id`);
    if (allIds.has(valid)) {
      throw new BoardGraphError('DUPLICATE_ID', `Duplicate ${kind} id "${valid}"`, { id: valid, kind });
    }
    allIds.add(valid);
    return valid;
  };

  registerId(board.id, 'board');

  const nodesById = new Map<BoardId, BoardNode>();
  for (const node of board.nodes) {
    const id = registerId(node.id, 'node');
    assertFiniteGeometry(node);
    nodesById.set(id, node);
  }

  const groupsById = new Map<BoardId, BoardGroup>();
  for (const group of board.groups) {
    const id = registerId(group.id, 'group');
    groupsById.set(id, group);
  }

  for (const edge of board.edges) {
    registerId(edge.id, 'edge');
    if (edge.from === edge.to) {
      throw new BoardGraphError(
        'SELF_LOOP',
        `Edge "${edge.id}" cannot connect node "${edge.from}" to itself`,
        { edgeId: edge.id, nodeId: edge.from },
      );
    }
    if (!nodesById.has(edge.from)) {
      const code: GraphErrorCode = groupsById.has(edge.from) ? 'INVALID_ENDPOINT' : 'DANGLING_EDGE';
      throw new BoardGraphError(
        code,
        `Edge "${edge.id}" references missing or non-node source "${edge.from}"`,
        { edgeId: edge.id, endpoint: 'from', refId: edge.from },
      );
    }
    if (!nodesById.has(edge.to)) {
      const code: GraphErrorCode = groupsById.has(edge.to) ? 'INVALID_ENDPOINT' : 'DANGLING_EDGE';
      throw new BoardGraphError(
        code,
        `Edge "${edge.id}" references missing or non-node target "${edge.to}"`,
        { edgeId: edge.id, endpoint: 'to', refId: edge.to },
      );
    }
  }

  // Validate group references, membership uniqueness, and build adjacency for cycle detection.
  const childGroupsByParent = new Map<BoardId, Set<BoardId>>();
  const ownerGroupOfNode = new Map<BoardId, BoardId>();
  const ownerGroupOfGroup = new Map<BoardId, BoardId>();

  const addGroupEdge = (parentId: BoardId, childId: BoardId): void => {
    if (parentId === childId) {
      throw new BoardGraphError(
        'GROUP_CYCLE',
        `Group "${parentId}" cannot contain itself`,
        { groupId: parentId, cycle: [parentId, childId] },
      );
    }
    let children = childGroupsByParent.get(parentId);
    if (!children) {
      children = new Set<BoardId>();
      childGroupsByParent.set(parentId, children);
    }
    children.add(childId);
  };

  for (const group of board.groups) {
    if (group.parentGroupId !== null) {
      if (!groupsById.has(group.parentGroupId)) {
        throw new BoardGraphError(
          'MISSING_REFERENCE',
          `Group "${group.id}" references missing parentGroupId "${group.parentGroupId}"`,
          { groupId: group.id, parentGroupId: group.parentGroupId },
        );
      }
      const existingParent = ownerGroupOfGroup.get(group.id);
      if (existingParent !== undefined && existingParent !== group.parentGroupId) {
        throw new BoardGraphError(
          'CONFLICTING_GROUP_PARENT',
          `Group "${group.id}" has conflicting parents "${existingParent}" and "${group.parentGroupId}"`,
          { groupId: group.id },
        );
      }
      ownerGroupOfGroup.set(group.id, group.parentGroupId);
      addGroupEdge(group.parentGroupId, group.id);
    }

    const seenInGroup = new Set<BoardId>();
    for (const memberId of group.memberIds) {
      if (seenInGroup.has(memberId)) {
        throw new BoardGraphError(
          'DUPLICATE_GROUP_MEMBER',
          `Group "${group.id}" lists member "${memberId}" more than once`,
          { groupId: group.id, memberId },
        );
      }
      seenInGroup.add(memberId);

      if (memberId === group.id) {
        throw new BoardGraphError(
          'GROUP_CYCLE',
          `Group "${group.id}" cannot contain itself`,
          { groupId: group.id, cycle: [group.id, memberId] },
        );
      }
      if (nodesById.has(memberId)) {
        const existingOwner = ownerGroupOfNode.get(memberId);
        if (existingOwner !== undefined && existingOwner !== group.id) {
          throw new BoardGraphError(
            'CONFLICTING_GROUP_PARENT',
            `Node "${memberId}" belongs to both "${existingOwner}" and "${group.id}"`,
            { nodeId: memberId, groups: [existingOwner, group.id] },
          );
        }
        ownerGroupOfNode.set(memberId, group.id);
      } else if (groupsById.has(memberId)) {
        const existingParent = ownerGroupOfGroup.get(memberId);
        if (existingParent !== undefined && existingParent !== group.id) {
          throw new BoardGraphError(
            'CONFLICTING_GROUP_PARENT',
            `Group "${memberId}" belongs to both "${existingParent}" and "${group.id}"`,
            { groupId: memberId, parents: [existingParent, group.id] },
          );
        }
        ownerGroupOfGroup.set(memberId, group.id);
        addGroupEdge(group.id, memberId);
      } else {
        throw new BoardGraphError(
          'MISSING_REFERENCE',
          `Group "${group.id}" references missing member "${memberId}"`,
          { groupId: group.id, memberId },
        );
      }
    }
  }

  for (const node of board.nodes) {
    if (node.groupId !== null && !groupsById.has(node.groupId)) {
      throw new BoardGraphError(
        'MISSING_REFERENCE',
        `Node "${node.id}" references missing groupId "${node.groupId}"`,
        { nodeId: node.id, groupId: node.groupId },
      );
    }
    const memberOwner = ownerGroupOfNode.get(node.id);
    if (node.groupId !== null && memberOwner !== undefined && memberOwner !== node.groupId) {
      throw new BoardGraphError(
        'CONFLICTING_GROUP_PARENT',
        `Node "${node.id}" has groupId "${node.groupId}" but is listed in group "${memberOwner}"`,
        { nodeId: node.id, groupId: node.groupId, memberOwner },
      );
    }
  }

  // Detect cycles and enforce nesting depth using 3-color DFS (0 = unvisited, 1 = visiting, 2 = visited).
  const color = new Map<BoardId, 0 | 1 | 2>();
  const stack: BoardId[] = [];
  const depthMemo = new Map<BoardId, number>();

  const dfs = (groupId: BoardId): number => {
    const state = color.get(groupId) ?? 0;
    if (state === 1) {
      const cycleStart = stack.indexOf(groupId);
      const cycle = [...stack.slice(cycleStart), groupId];
      throw new BoardGraphError(
        'GROUP_CYCLE',
        `Cyclic group hierarchy detected: ${cycle.join(' -> ')}`,
        { cycle },
      );
    }
    if (state === 2) {
      return depthMemo.get(groupId) ?? 1;
    }

    color.set(groupId, 1);
    stack.push(groupId);
    let maxChildDepth = 0;
    for (const childId of childGroupsByParent.get(groupId) ?? []) {
      maxChildDepth = Math.max(maxChildDepth, dfs(childId));
    }
    stack.pop();
    color.set(groupId, 2);

    const depth = 1 + maxChildDepth;
    if (depth > limits.maxGroupDepth) {
      throw new BoardGraphError(
        'GROUP_DEPTH_LIMIT',
        `Group nesting depth ${depth} exceeds limit ${limits.maxGroupDepth}`,
        { groupId, depth, limit: limits.maxGroupDepth },
      );
    }
    depthMemo.set(groupId, depth);
    return depth;
  };

  for (const group of board.groups) {
    dfs(group.id);
  }
}

export interface GroupExpansion {
  readonly groupIds: ReadonlySet<BoardId>;
  readonly nodeIds: ReadonlySet<BoardId>;
}

export function resolveGroupMembers(board: Board, rootGroupId: BoardId): GroupExpansion {
  const groupsById = new Map(board.groups.map((group) => [group.id, group]));
  if (!groupsById.has(rootGroupId)) {
    throw new BoardGraphError(
      'MISSING_REFERENCE',
      `Group "${rootGroupId}" does not exist`,
      { groupId: rootGroupId },
    );
  }
  const nodesById = new Map(board.nodes.map((node) => [node.id, node]));
  const visitedGroups = new Set<BoardId>();
  const visitingGroups = new Set<BoardId>();
  const memberNodes = new Set<BoardId>();

  const walk = (groupId: BoardId): void => {
    if (visitingGroups.has(groupId)) {
      throw new BoardGraphError('GROUP_CYCLE', `Cycle encountered while expanding group "${groupId}"`, {
        groupId,
      });
    }
    if (visitedGroups.has(groupId)) return;
    visitingGroups.add(groupId);

    const group = groupsById.get(groupId);
    if (group) {
      for (const memberId of group.memberIds) {
        if (nodesById.has(memberId)) {
          memberNodes.add(memberId);
        } else if (groupsById.has(memberId)) {
          walk(memberId);
        }
      }
      for (const node of board.nodes) {
        if (node.groupId === groupId) memberNodes.add(node.id);
      }
      for (const childGroup of board.groups) {
        if (childGroup.parentGroupId === groupId) walk(childGroup.id);
      }
    }

    visitingGroups.delete(groupId);
    visitedGroups.add(groupId);
  };

  walk(rootGroupId);
  return { groupIds: visitedGroups, nodeIds: memberNodes };
}

export function normalizeLayerIndices<T extends { readonly layerIndex: number }>(
  items: readonly T[],
): readonly T[] {
  return items.map((item, idx) => (item.layerIndex === idx ? item : { ...item, layerIndex: idx }));
}
