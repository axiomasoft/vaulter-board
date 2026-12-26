export type BoardId = string & { readonly __brand: 'BoardId' };

export const BOARD_NODE_KINDS = [
  'rectangle',
  'roundedRectangle',
  'ellipse',
  'diamond',
  'terminator',
  'parallelogram',
  'document',
  'cylinder',
  'hexagon',
  'triangle',
  'cloud',
  'swimlane',
  'container',
  'note',
  'text',
  'frame',
  'comment',
  'image',
  'unknown',
] as const;

export type BoardNodeKind = (typeof BOARD_NODE_KINDS)[number];

export const BOARD_EDGE_ROUTINGS = ['straight', 'elbow', 'curved'] as const;
export type BoardEdgeRouting = (typeof BOARD_EDGE_ROUTINGS)[number];

export const BOARD_LAYER_ORDERS = ['front', 'forward', 'backward', 'back'] as const;
export type BoardLayerOrder = (typeof BOARD_LAYER_ORDERS)[number];

export const BOARD_ARROWHEADS = ['none', 'arrow', 'triangle', 'diamond', 'circle'] as const;
export type BoardArrowhead = (typeof BOARD_ARROWHEADS)[number];

export const BOARD_ALIGNMENTS = ['left', 'center', 'right', 'top', 'middle', 'bottom'] as const;
export type BoardAlignment = (typeof BOARD_ALIGNMENTS)[number];

export const BOARD_DISTRIBUTIONS = ['horizontal', 'vertical'] as const;
export type BoardDistributionAxis = (typeof BOARD_DISTRIBUTIONS)[number];

const NODE_KIND_SET: ReadonlySet<string> = new Set(BOARD_NODE_KINDS);
const EDGE_ROUTING_SET: ReadonlySet<string> = new Set(BOARD_EDGE_ROUTINGS);
const LAYER_ORDER_SET: ReadonlySet<string> = new Set(BOARD_LAYER_ORDERS);
const ARROWHEAD_SET: ReadonlySet<string> = new Set(BOARD_ARROWHEADS);
const ALIGNMENT_SET: ReadonlySet<string> = new Set(BOARD_ALIGNMENTS);
const DISTRIBUTION_SET: ReadonlySet<string> = new Set(BOARD_DISTRIBUTIONS);

const SAFE_COLOR_RE = /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent|none)$/;
const FORBIDDEN_META_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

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

export interface BoardNodeStyle {
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly textColor?: string;
  readonly fontSize?: number;
  readonly opacity?: number;
  readonly dash?: 'solid' | 'dashed' | 'dotted';
}

export interface BoardEdgeStyle {
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly dash?: 'solid' | 'dashed' | 'dotted';
}

export type BoardMetaValue = string | number | boolean | null;

export interface BoardNode {
  readonly id: BoardId;
  readonly kind: BoardNodeKind;
  readonly geometry: NodeGeometry;
  readonly text: string;
  readonly locked: boolean;
  readonly layerIndex: number;
  readonly groupId: BoardId | null;
  readonly style?: BoardNodeStyle;
  readonly meta?: Readonly<Record<string, BoardMetaValue>>;
}

export interface BoardEdge {
  readonly id: BoardId;
  readonly from: BoardId;
  readonly to: BoardId;
  readonly routing: BoardEdgeRouting;
  readonly label?: string;
  readonly startHead?: BoardArrowhead;
  readonly endHead?: BoardArrowhead;
  readonly style?: BoardEdgeStyle;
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
  readonly kind: 'native' | 'vsdx-import' | 'mermaid-import';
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
  readonly maxTextLength?: number;
  readonly maxLabelLength?: number;
  readonly maxAppliedCommandIds?: number;
  readonly maxBatchIdLength?: number;
  readonly maxMetaKeys?: number;
  readonly maxMetaStringLength?: number;
}

export const DEFAULT_GRAPH_LIMITS: Required<GraphLimits> = {
  maxNodes: 5000,
  maxEdges: 10000,
  maxGroups: 1000,
  maxGroupDepth: 32,
  maxTextLength: 20000,
  maxLabelLength: 2000,
  maxAppliedCommandIds: 1000,
  maxBatchIdLength: 256,
  maxMetaKeys: 64,
  maxMetaStringLength: 4096,
};

export type GraphErrorCode =
  | 'INVALID_ID'
  | 'DUPLICATE_ID'
  | 'INVALID_GEOMETRY'
  | 'INVALID_ENUM'
  | 'INVALID_STYLE'
  | 'INVALID_META'
  | 'MISSING_REFERENCE'
  | 'DANGLING_EDGE'
  | 'SELF_LOOP'
  | 'INVALID_ENDPOINT'
  | 'GROUP_CYCLE'
  | 'GROUP_DEPTH_LIMIT'
  | 'DUPLICATE_GROUP_MEMBER'
  | 'CONFLICTING_GROUP_PARENT'
  | 'INCONSISTENT_GROUP_MEMBERSHIP'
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

export function isValidNodeKind(value: unknown): value is BoardNodeKind {
  return typeof value === 'string' && NODE_KIND_SET.has(value);
}

export function isValidEdgeRouting(value: unknown): value is BoardEdgeRouting {
  return typeof value === 'string' && EDGE_ROUTING_SET.has(value);
}

export function isValidLayerOrder(value: unknown): value is BoardLayerOrder {
  return typeof value === 'string' && LAYER_ORDER_SET.has(value);
}

export function isValidArrowhead(value: unknown): value is BoardArrowhead {
  return typeof value === 'string' && ARROWHEAD_SET.has(value);
}

export function isValidAlignment(value: unknown): value is BoardAlignment {
  return typeof value === 'string' && ALIGNMENT_SET.has(value);
}

export function isValidDistributionAxis(value: unknown): value is BoardDistributionAxis {
  return typeof value === 'string' && DISTRIBUTION_SET.has(value);
}

export function isSafeColor(value: string): boolean {
  return SAFE_COLOR_RE.test(value);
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

function browserSafeRandomUuid(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    throw new Error('Web Crypto CSPRNG is unavailable in this environment');
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createOpaqueId(prefix = 'obj'): BoardId {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'obj';
  return assertOpaqueId(`${safePrefix}_${browserSafeRandomUuid()}`, 'generatedId');
}

export function cloneMeta(
  meta: Readonly<Record<string, BoardMetaValue>> | undefined,
): Readonly<Record<string, BoardMetaValue>> | undefined {
  if (!meta) return undefined;
  const out = Object.create(null) as Record<string, BoardMetaValue>;
  for (const key of Object.keys(meta)) {
    if (FORBIDDEN_META_KEYS.has(key)) continue;
    out[key] = meta[key];
  }
  return out;
}

export function cloneNodeStyle(style: BoardNodeStyle | undefined): BoardNodeStyle | undefined {
  if (!style) return undefined;
  return { ...style };
}

export function cloneEdgeStyle(style: BoardEdgeStyle | undefined): BoardEdgeStyle | undefined {
  if (!style) return undefined;
  return { ...style };
}

export function cloneNode(node: BoardNode): BoardNode {
  return {
    ...node,
    geometry: { ...node.geometry },
    ...(node.style ? { style: cloneNodeStyle(node.style) } : {}),
    ...(node.meta ? { meta: cloneMeta(node.meta) } : {}),
  };
}

export function cloneEdge(edge: BoardEdge): BoardEdge {
  return {
    ...edge,
    ...(edge.style ? { style: cloneEdgeStyle(edge.style) } : {}),
    points: edge.points.map((pt) => ({ ...pt })),
  };
}

export function cloneGroup(group: BoardGroup): BoardGroup {
  return {
    ...group,
    memberIds: [...group.memberIds],
  };
}

export function createBoard(options: {
  id?: string;
  nodes?: readonly BoardNode[];
  edges?: readonly BoardEdge[];
  groups?: readonly BoardGroup[];
  version?: number;
  appliedCommandIds?: readonly string[];
  source?: BoardSourceRef;
  limits?: GraphLimits;
} = {}): Board {
  const board: Board = {
    id: options.id !== undefined ? assertOpaqueId(options.id, 'boardId') : createOpaqueId('brd'),
    version: options.version ?? 0,
    nodes: options.nodes ? options.nodes.map(cloneNode) : [],
    edges: options.edges ? options.edges.map(cloneEdge) : [],
    groups: options.groups ? options.groups.map(cloneGroup) : [],
    appliedCommandIds: options.appliedCommandIds ? [...options.appliedCommandIds] : [],
    ...(options.source ? { source: { ...options.source } } : {}),
  };
  validateGraph(board, options.limits);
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
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const midX = (start.x + end.x) / 2 - dy * 0.12;
    const midY = (start.y + end.y) / 2 + dx * 0.12;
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

function resolveGraphLimits(limits: GraphLimits): Required<GraphLimits> {
  return {
    maxNodes: limits.maxNodes,
    maxEdges: limits.maxEdges,
    maxGroups: limits.maxGroups,
    maxGroupDepth: limits.maxGroupDepth,
    maxTextLength: limits.maxTextLength ?? DEFAULT_GRAPH_LIMITS.maxTextLength,
    maxLabelLength: limits.maxLabelLength ?? DEFAULT_GRAPH_LIMITS.maxLabelLength,
    maxAppliedCommandIds: limits.maxAppliedCommandIds ?? DEFAULT_GRAPH_LIMITS.maxAppliedCommandIds,
    maxBatchIdLength: limits.maxBatchIdLength ?? DEFAULT_GRAPH_LIMITS.maxBatchIdLength,
    maxMetaKeys: limits.maxMetaKeys ?? DEFAULT_GRAPH_LIMITS.maxMetaKeys,
    maxMetaStringLength: limits.maxMetaStringLength ?? DEFAULT_GRAPH_LIMITS.maxMetaStringLength,
  };
}

function assertFiniteGeometry(node: BoardNode): void {
  const g = node.geometry;
  if (
    !g ||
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

function assertValidNodeStyle(nodeId: BoardId, style: BoardNodeStyle | undefined): void {
  if (style === undefined) return;
  if (style.fill !== undefined && !isSafeColor(style.fill)) {
    throw new BoardGraphError('INVALID_STYLE', `Node "${nodeId}" has unsafe fill color`, { nodeId });
  }
  if (style.stroke !== undefined && !isSafeColor(style.stroke)) {
    throw new BoardGraphError('INVALID_STYLE', `Node "${nodeId}" has unsafe stroke color`, { nodeId });
  }
  if (style.textColor !== undefined && !isSafeColor(style.textColor)) {
    throw new BoardGraphError('INVALID_STYLE', `Node "${nodeId}" has unsafe textColor`, { nodeId });
  }
  if (style.strokeWidth !== undefined && (!Number.isFinite(style.strokeWidth) || style.strokeWidth < 0 || style.strokeWidth > 64)) {
    throw new BoardGraphError('INVALID_STYLE', `Node "${nodeId}" has invalid strokeWidth`, { nodeId });
  }
  if (style.fontSize !== undefined && (!Number.isFinite(style.fontSize) || style.fontSize < 4 || style.fontSize > 256)) {
    throw new BoardGraphError('INVALID_STYLE', `Node "${nodeId}" has invalid fontSize`, { nodeId });
  }
  if (style.opacity !== undefined && (!Number.isFinite(style.opacity) || style.opacity < 0 || style.opacity > 1)) {
    throw new BoardGraphError('INVALID_STYLE', `Node "${nodeId}" has invalid opacity`, { nodeId });
  }
  if (style.dash !== undefined && style.dash !== 'solid' && style.dash !== 'dashed' && style.dash !== 'dotted') {
    throw new BoardGraphError('INVALID_STYLE', `Node "${nodeId}" has invalid dash style`, { nodeId });
  }
}

function assertValidEdgeStyle(edgeId: BoardId, style: BoardEdgeStyle | undefined): void {
  if (style === undefined) return;
  if (style.stroke !== undefined && !isSafeColor(style.stroke)) {
    throw new BoardGraphError('INVALID_STYLE', `Edge "${edgeId}" has unsafe stroke color`, { edgeId });
  }
  if (style.strokeWidth !== undefined && (!Number.isFinite(style.strokeWidth) || style.strokeWidth < 0 || style.strokeWidth > 64)) {
    throw new BoardGraphError('INVALID_STYLE', `Edge "${edgeId}" has invalid strokeWidth`, { edgeId });
  }
  if (style.dash !== undefined && style.dash !== 'solid' && style.dash !== 'dashed' && style.dash !== 'dotted') {
    throw new BoardGraphError('INVALID_STYLE', `Edge "${edgeId}" has invalid dash style`, { edgeId });
  }
}

function assertValidMeta(
  nodeId: BoardId,
  meta: Readonly<Record<string, BoardMetaValue>> | undefined,
  limits: Required<GraphLimits>,
): void {
  if (meta === undefined) return;
  const keys = Object.keys(meta);
  if (keys.length > limits.maxMetaKeys) {
    throw new BoardGraphError('LIMIT_EXCEEDED', `Node "${nodeId}" meta exceeds ${limits.maxMetaKeys} keys`, { nodeId });
  }
  for (const key of keys) {
    if (FORBIDDEN_META_KEYS.has(key) || key.length === 0 || key.length > 128) {
      throw new BoardGraphError('INVALID_META', `Node "${nodeId}" has invalid meta key "${key}"`, { nodeId, key });
    }
    const val = meta[key];
    if (val === null || typeof val === 'boolean') continue;
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        throw new BoardGraphError('INVALID_META', `Node "${nodeId}" meta "${key}" must be finite`, { nodeId, key });
      }
      continue;
    }
    if (typeof val === 'string') {
      if (val.length > limits.maxMetaStringLength) {
        throw new BoardGraphError('LIMIT_EXCEEDED', `Node "${nodeId}" meta "${key}" exceeds max length`, { nodeId, key });
      }
      continue;
    }
    throw new BoardGraphError('INVALID_META', `Node "${nodeId}" meta "${key}" has unsupported value type`, { nodeId, key });
  }
}

export function validateGraph(
  board: Board,
  rawLimits: GraphLimits = DEFAULT_GRAPH_LIMITS,
): void {
  const limits = resolveGraphLimits(rawLimits);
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
    if (!isValidNodeKind(node.kind)) {
      throw new BoardGraphError('INVALID_ENUM', `Node "${id}" has unsupported kind "${String(node.kind)}"`, { nodeId: id, kind: node.kind });
    }
    assertFiniteGeometry(node);
    if (!Number.isFinite(node.layerIndex)) {
      throw new BoardGraphError('INVALID_GEOMETRY', `Node "${id}" has non-finite layerIndex`, { nodeId: id });
    }
    if (typeof node.text !== 'string' || node.text.length > limits.maxTextLength) {
      throw new BoardGraphError('LIMIT_EXCEEDED', `Node "${id}" text exceeds limit ${limits.maxTextLength}`, { nodeId: id });
    }
    assertValidNodeStyle(id, node.style);
    assertValidMeta(id, node.meta, limits);
    nodesById.set(id, node);
  }

  const groupsById = new Map<BoardId, BoardGroup>();
  for (const group of board.groups) {
    const id = registerId(group.id, 'group');
    if (!Number.isFinite(group.layerIndex)) {
      throw new BoardGraphError('INVALID_GEOMETRY', `Group "${id}" has non-finite layerIndex`, { groupId: id });
    }
    if (group.name !== undefined && (typeof group.name !== 'string' || group.name.length > limits.maxLabelLength)) {
      throw new BoardGraphError('LIMIT_EXCEEDED', `Group "${id}" name exceeds limit ${limits.maxLabelLength}`, { groupId: id });
    }
    groupsById.set(id, group);
  }

  for (const edge of board.edges) {
    const edgeId = registerId(edge.id, 'edge');
    if (edge.from === edge.to) {
      throw new BoardGraphError(
        'SELF_LOOP',
        `Edge "${edgeId}" cannot connect node "${edge.from}" to itself`,
        { edgeId, nodeId: edge.from },
      );
    }
    if (!nodesById.has(edge.from)) {
      const code: GraphErrorCode = groupsById.has(edge.from) ? 'INVALID_ENDPOINT' : 'DANGLING_EDGE';
      throw new BoardGraphError(
        code,
        `Edge "${edgeId}" references missing or non-node source "${edge.from}"`,
        { edgeId, endpoint: 'from', refId: edge.from },
      );
    }
    if (!nodesById.has(edge.to)) {
      const code: GraphErrorCode = groupsById.has(edge.to) ? 'INVALID_ENDPOINT' : 'DANGLING_EDGE';
      throw new BoardGraphError(
        code,
        `Edge "${edgeId}" references missing or non-node target "${edge.to}"`,
        { edgeId, endpoint: 'to', refId: edge.to },
      );
    }
    if (!isValidEdgeRouting(edge.routing)) {
      throw new BoardGraphError('INVALID_ENUM', `Edge "${edgeId}" has unsupported routing "${String(edge.routing)}"`, { edgeId });
    }
    if (edge.startHead !== undefined && !isValidArrowhead(edge.startHead)) {
      throw new BoardGraphError('INVALID_ENUM', `Edge "${edgeId}" has unsupported startHead "${String(edge.startHead)}"`, { edgeId });
    }
    if (edge.endHead !== undefined && !isValidArrowhead(edge.endHead)) {
      throw new BoardGraphError('INVALID_ENUM', `Edge "${edgeId}" has unsupported endHead "${String(edge.endHead)}"`, { edgeId });
    }
    if (!Number.isFinite(edge.layerIndex)) {
      throw new BoardGraphError('INVALID_GEOMETRY', `Edge "${edgeId}" has non-finite layerIndex`, { edgeId });
    }
    if (edge.label !== undefined && (typeof edge.label !== 'string' || edge.label.length > limits.maxLabelLength)) {
      throw new BoardGraphError('LIMIT_EXCEEDED', `Edge "${edgeId}" label exceeds limit ${limits.maxLabelLength}`, { edgeId });
    }
    assertValidEdgeStyle(edgeId, edge.style);
    for (const pt of edge.points) {
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
        throw new BoardGraphError('INVALID_GEOMETRY', `Edge "${edgeId}" has non-finite point coordinates`, { edgeId });
      }
    }
  }

  // Validate group references, membership uniqueness, and build adjacency for cycle detection.
  const childGroupsByParent = new Map<BoardId, Set<BoardId>>();
  const ownerGroupOfNode = new Map<BoardId, BoardId>();
  const ownerGroupOfGroup = new Map<BoardId, BoardId>();
  const listedChildGroups = new Map<BoardId, BoardId>();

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
        listedChildGroups.set(memberId, group.id);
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

  // Enforce bidirectional group-membership invariant:
  // node.groupId === g.id <=> g.memberIds.includes(node.id)
  // child.parentGroupId === p.id <=> p.memberIds.includes(child.id)
  for (const node of board.nodes) {
    if (node.groupId !== null && !groupsById.has(node.groupId)) {
      throw new BoardGraphError(
        'MISSING_REFERENCE',
        `Node "${node.id}" references missing groupId "${node.groupId}"`,
        { nodeId: node.id, groupId: node.groupId },
      );
    }
    const memberOwner = ownerGroupOfNode.get(node.id) ?? null;
    if (node.groupId !== null && memberOwner !== null && memberOwner !== node.groupId) {
      throw new BoardGraphError(
        'CONFLICTING_GROUP_PARENT',
        `Node "${node.id}" has groupId "${node.groupId}" but is listed in group "${memberOwner}"`,
        { nodeId: node.id, groupId: node.groupId, memberOwner },
      );
    }
    if (node.groupId !== memberOwner) {
      throw new BoardGraphError(
        'INCONSISTENT_GROUP_MEMBERSHIP',
        `Node "${node.id}" groupId (${String(node.groupId)}) does not match group memberIds (${String(memberOwner)})`,
        { nodeId: node.id, groupId: node.groupId, memberOwner },
      );
    }
  }

  for (const group of board.groups) {
    const listedParent = listedChildGroups.get(group.id) ?? null;
    if (group.parentGroupId !== listedParent) {
      throw new BoardGraphError(
        'INCONSISTENT_GROUP_MEMBERSHIP',
        `Group "${group.id}" parentGroupId (${String(group.parentGroupId)}) does not match parent memberIds (${String(listedParent)})`,
        { groupId: group.id, parentGroupId: group.parentGroupId, listedParent },
      );
    }
  }
}

export interface GroupExpansion {
  readonly groupIds: ReadonlySet<BoardId>;
  readonly nodeIds: ReadonlySet<BoardId>;
}

/**
 * Expands a group recursively in O(N + G) time using pre-indexed adjacency maps.
 */
export function resolveGroupMembers(board: Board, rootGroupId: BoardId): GroupExpansion {
  const groupsById = new Map<BoardId, BoardGroup>();
  const childGroupsByParent = new Map<BoardId, BoardId[]>();
  for (const group of board.groups) {
    groupsById.set(group.id, group);
    if (group.parentGroupId !== null) {
      let list = childGroupsByParent.get(group.parentGroupId);
      if (!list) {
        list = [];
        childGroupsByParent.set(group.parentGroupId, list);
      }
      list.push(group.id);
    }
  }
  if (!groupsById.has(rootGroupId)) {
    throw new BoardGraphError(
      'MISSING_REFERENCE',
      `Group "${rootGroupId}" does not exist`,
      { groupId: rootGroupId },
    );
  }

  const nodesById = new Map<BoardId, BoardNode>();
  const nodesByGroup = new Map<BoardId, BoardId[]>();
  for (const node of board.nodes) {
    nodesById.set(node.id, node);
    if (node.groupId !== null) {
      let list = nodesByGroup.get(node.groupId);
      if (!list) {
        list = [];
        nodesByGroup.set(node.groupId, list);
      }
      list.push(node.id);
    }
  }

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
      for (const nodeId of nodesByGroup.get(groupId) ?? []) {
        memberNodes.add(nodeId);
      }
      for (const childGroupId of childGroupsByParent.get(groupId) ?? []) {
        walk(childGroupId);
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

export interface BoardOutline {
  readonly boardId: BoardId;
  readonly version: number;
  readonly counts: {
    readonly nodes: number;
    readonly edges: number;
    readonly groups: number;
    readonly frames: number;
  };
  readonly frames: readonly { readonly id: BoardId; readonly title: string; readonly kind: BoardNodeKind }[];
  readonly groups: readonly {
    readonly id: BoardId;
    readonly name: string;
    readonly parentGroupId: BoardId | null;
    readonly memberCount: number;
  }[];
  readonly nodes: readonly {
    readonly id: BoardId;
    readonly kind: BoardNodeKind;
    readonly text: string;
    readonly groupId: BoardId | null;
    readonly locked: boolean;
  }[];
  readonly connections: readonly {
    readonly id: BoardId;
    readonly from: BoardId;
    readonly to: BoardId;
    readonly label?: string;
    readonly routing: BoardEdgeRouting;
  }[];
}

export function summarizeBoardOutline(board: Board): BoardOutline {
  const frames = board.nodes
    .filter((node) => node.kind === 'frame' || node.kind === 'swimlane')
    .map((node) => ({ id: node.id, title: node.text, kind: node.kind }));

  return {
    boardId: board.id,
    version: board.version,
    counts: {
      nodes: board.nodes.length,
      edges: board.edges.length,
      groups: board.groups.length,
      frames: frames.length,
    },
    frames,
    groups: board.groups.map((group) => ({
      id: group.id,
      name: group.name ?? '',
      parentGroupId: group.parentGroupId,
      memberCount: group.memberIds.length,
    })),
    nodes: board.nodes.map((node) => ({
      id: node.id,
      kind: node.kind,
      text: node.text,
      groupId: node.groupId,
      locked: node.locked,
    })),
    connections: board.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      ...(edge.label !== undefined ? { label: edge.label } : {}),
      routing: edge.routing,
    })),
  };
}
