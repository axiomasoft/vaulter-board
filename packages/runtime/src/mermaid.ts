import {
  assertOpaqueId,
  createBoard,
  createOpaqueId,
  recomputeEdgePoints,
  validateGraph,
  type Board,
  type BoardEdge,
  type BoardGroup,
  type BoardId,
  type BoardNode,
  type BoardNodeKind,
} from './graph.ts';

export type MermaidDirection = 'TD' | 'LR' | 'RL' | 'BT';

export interface ImportMermaidOptions {
  readonly boardId?: string;
  readonly idFactory?: (prefix: string) => BoardId;
  readonly maxSourceBytes?: number;
  readonly maxNodes?: number;
  readonly maxEdges?: number;
}

export interface ImportMermaidResult {
  readonly board: Board;
  readonly direction: MermaidDirection;
  readonly warnings: readonly string[];
}

export interface ExportMermaidOptions {
  readonly direction?: MermaidDirection;
}

const BRACKET_SHAPES: readonly [string, string, BoardNodeKind][] = [
  ['([', '])', 'terminator'],
  ['[(', ')]', 'cylinder'],
  ['(((', ')))', 'ellipse'],
  ['((', '))', 'ellipse'],
  ['{{', '}}', 'hexagon'],
  ['[/', '/]', 'parallelogram'],
  ['[\\', '\\]', 'parallelogram'],
  ['[', ']', 'rectangle'],
  ['(', ')', 'roundedRectangle'],
  ['{', '}', 'diamond'],
];

const ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*/;
const LINK_RE =
  /^(<)?(-{2,}>|-{3,}|={2,}>|={3,}|-\.+->|-\.+-)(?:\s*\|([^|]*)\|)?/;
const WORDED_LINK_RE =
  /^(<)?(--|==|-\.)\s*([^|<>=-][^|]*?)\s*(-{2,}|={2,}|\.+-)(>)?/;

function unquoteMermaidLabel(raw: string): string {
  return raw
    .trim()
    .replace(/^"([\s\S]*)"$/, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .trim();
}

function parseNodeToken(
  line: string,
  at: number,
): { id: string; text?: string; kind?: BoardNodeKind; end: number } | null {
  const idMatch = ID_RE.exec(line.slice(at));
  if (!idMatch) return null;
  const id = idMatch[0];
  let end = at + id.length;
  let text: string | undefined;
  let kind: BoardNodeKind | undefined;

  for (const [open, close, shapeKind] of BRACKET_SHAPES) {
    if (!line.startsWith(open, end)) continue;
    const start = end + open.length;
    const stop = line.indexOf(close, start);
    if (stop < 0) continue;
    text = unquoteMermaidLabel(line.slice(start, stop));
    kind = shapeKind;
    end = stop + close.length;
    break;
  }

  return { id, text, kind, end };
}

/**
 * Imports a Mermaid flowchart (`flowchart TD/LR/...` or `graph ...`) into an immutable Board
 * with layered topological coordinates and subgraph-to-BoardGroup mapping.
 */
export function importMermaidToBoard(
  source: string,
  options: ImportMermaidOptions = {},
): ImportMermaidResult {
  const maxBytes = options.maxSourceBytes ?? 512 * 1024;
  if (source.length > maxBytes) {
    throw new Error(`Mermaid source exceeds maximum length of ${maxBytes} characters`);
  }

  const maxNodes = options.maxNodes ?? 5000;
  const maxEdges = options.maxEdges ?? 10000;
  const idFactory = options.idFactory ?? createOpaqueId;
  const warnings: string[] = [];

  const rawLines = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('%%') && !l.startsWith('```'));

  let direction: MermaidDirection = 'TD';
  let startIdx = 0;
  if (rawLines.length > 0) {
    const headerMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(rawLines[0]);
    if (headerMatch) {
      const dir = headerMatch[1].toUpperCase();
      direction = dir === 'TB' ? 'TD' : (dir as MermaidDirection);
      startIdx = 1;
    }
  }

  interface ParsedNode {
    key: string;
    text: string;
    kind: BoardNodeKind;
    subgraphKey: string | null;
  }
  interface ParsedEdge {
    fromKey: string;
    toKey: string;
    label?: string;
    dashed: boolean;
    bidirectional: boolean;
    hasArrow: boolean;
  }
  interface ParsedSubgraph {
    key: string;
    name: string;
    parentKey: string | null;
  }

  const parsedNodes = new Map<string, ParsedNode>();
  const parsedEdges: ParsedEdge[] = [];
  const subgraphs = new Map<string, ParsedSubgraph>();
  const subgraphStack: string[] = [];

  const upsertNode = (key: string, text?: string, kind?: BoardNodeKind): void => {
    const currentSubgraph = subgraphStack.length > 0 ? subgraphStack[subgraphStack.length - 1] : null;
    const existing = parsedNodes.get(key);
    if (!existing) {
      if (parsedNodes.size >= maxNodes) {
        warnings.push(`Node limit (${maxNodes}) reached; skipped "${key}"`);
        return;
      }
      parsedNodes.set(key, {
        key,
        text: text ?? key,
        kind: kind ?? 'rectangle',
        subgraphKey: currentSubgraph,
      });
    } else {
      if (text !== undefined) existing.text = text;
      if (kind !== undefined) existing.kind = kind;
      if (existing.subgraphKey === null && currentSubgraph !== null) {
        existing.subgraphKey = currentSubgraph;
      }
    }
  };

  for (let i = startIdx; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (/^(?:classDef|class|style|linkStyle|click|direction)\b/i.test(line)) {
      continue;
    }
    const subMatch = /^subgraph\s+([A-Za-z0-9_.-]+)(?:\s*\[([^\]]*)\])?(?:\s+(.+))?$/i.exec(line);
    if (subMatch) {
      const key = subMatch[1];
      const name = unquoteMermaidLabel(subMatch[2] ?? subMatch[3] ?? key);
      const parentKey = subgraphStack.length > 0 ? subgraphStack[subgraphStack.length - 1] : null;
      if (!subgraphs.has(key)) {
        subgraphs.set(key, { key, name, parentKey });
      }
      subgraphStack.push(key);
      continue;
    }
    if (/^end$/i.test(line)) {
      subgraphStack.pop();
      continue;
    }

    let pos = 0;
    const skipWs = (): void => {
      while (pos < line.length && /\s/.test(line[pos])) pos++;
    };

    skipWs();
    let left = parseNodeToken(line, pos);
    if (!left) continue;
    upsertNode(left.id, left.text, left.kind);
    pos = left.end;

    while (pos < line.length) {
      skipWs();
      const rest = line.slice(pos);
      const plain = LINK_RE.exec(rest);
      const worded = plain ? null : WORDED_LINK_RE.exec(rest);
      const match = plain ?? worded;
      if (!match) break;

      pos += match[0].length;
      skipWs();
      const right = parseNodeToken(line, pos);
      if (!right) break;
      upsertNode(right.id, right.text, right.kind);
      pos = right.end;

      if (left.id !== right.id && parsedEdges.length < maxEdges) {
        const label = plain ? (plain[3] ? unquoteMermaidLabel(plain[3]) : undefined) : unquoteMermaidLabel(worded![3]);
        const arrowBody = plain ? plain[2] : worded![4];
        const hasArrow = plain ? arrowBody.endsWith('>') : Boolean(worded![5]);
        const bidirectional = Boolean(match[1]) && hasArrow;
        const dashed = plain ? arrowBody.startsWith('-.') : worded![2] === '-.';
        parsedEdges.push({
          fromKey: left.id,
          toKey: right.id,
          ...(label ? { label } : {}),
          dashed,
          bidirectional,
          hasArrow,
        });
      }
      left = right;
    }
  }

  // Compute simple topological layers via BFS from sources.
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const key of parsedNodes.keys()) {
    inDegree.set(key, 0);
    outgoing.set(key, []);
  }
  for (const e of parsedEdges) {
    if (!parsedNodes.has(e.fromKey) || !parsedNodes.has(e.toKey)) continue;
    outgoing.get(e.fromKey)!.push(e.toKey);
    inDegree.set(e.toKey, (inDegree.get(e.toKey) ?? 0) + 1);
  }

  const layerOf = new Map<string, number>();
  const queue: string[] = [];
  for (const [key, deg] of inDegree.entries()) {
    if (deg === 0) {
      layerOf.set(key, 0);
      queue.push(key);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    const currLayer = layerOf.get(curr) ?? 0;
    for (const next of outgoing.get(curr) ?? []) {
      const nextLayer = currLayer + 1;
      if (!layerOf.has(next) || (layerOf.get(next)! < nextLayer && nextLayer < parsedNodes.size)) {
        layerOf.set(next, nextLayer);
        queue.push(next);
      }
    }
  }
  for (const key of parsedNodes.keys()) {
    if (!layerOf.has(key)) layerOf.set(key, 0);
  }

  const perLayerCount = new Map<number, number>();
  const nodeIdMap = new Map<string, BoardId>();
  const groupIdMap = new Map<string, BoardId>();
  const groupMembers = new Map<BoardId, BoardId[]>();

  for (const sg of subgraphs.values()) {
    const gid = idFactory('mmd_grp');
    groupIdMap.set(sg.key, gid);
    groupMembers.set(gid, []);
  }

  const NODE_W = 160;
  const NODE_H = 64;
  const GAP_X = 64;
  const GAP_Y = 56;
  const horizontal = direction === 'LR' || direction === 'RL';
  const reversed = direction === 'RL' || direction === 'BT';
  const maxLayer = Math.max(0, ...layerOf.values());

  const nodes: BoardNode[] = [];
  for (const pNode of parsedNodes.values()) {
    const rawLayer = layerOf.get(pNode.key) ?? 0;
    const layer = reversed ? maxLayer - rawLayer : rawLayer;
    const slot = perLayerCount.get(layer) ?? 0;
    perLayerCount.set(layer, slot + 1);

    const x = horizontal ? layer * (NODE_W + GAP_X) + 40 : slot * (NODE_W + GAP_X) + 40;
    const y = horizontal ? slot * (NODE_H + GAP_Y) + 40 : layer * (NODE_H + GAP_Y) + 40;
    const id = idFactory('mmd_node');
    nodeIdMap.set(pNode.key, id);

    const groupId = pNode.subgraphKey ? (groupIdMap.get(pNode.subgraphKey) ?? null) : null;
    if (groupId !== null) {
      groupMembers.get(groupId)?.push(id);
    }

    nodes.push({
      id,
      kind: pNode.kind,
      geometry: { x, y, width: NODE_W, height: NODE_H, rotation: 0 },
      text: pNode.text,
      locked: false,
      layerIndex: nodes.length,
      groupId,
      meta: { mermaidId: pNode.key },
    });
  }

  const groups: BoardGroup[] = [];
  for (const sg of subgraphs.values()) {
    const gid = groupIdMap.get(sg.key)!;
    const parentGroupId = sg.parentKey ? (groupIdMap.get(sg.parentKey) ?? null) : null;
    if (parentGroupId !== null && parentGroupId !== gid) {
      groupMembers.get(parentGroupId)?.push(gid);
    }
    groups.push({
      id: gid,
      memberIds: groupMembers.get(gid) ?? [],
      parentGroupId: parentGroupId === gid ? null : parentGroupId,
      locked: false,
      layerIndex: groups.length,
      name: sg.name,
    });
  }

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const edges: BoardEdge[] = [];
  for (const pEdge of parsedEdges) {
    const from = nodeIdMap.get(pEdge.fromKey);
    const to = nodeIdMap.get(pEdge.toKey);
    if (!from || !to || from === to) continue;
    const draft: BoardEdge = {
      id: idFactory('mmd_edge'),
      from,
      to,
      routing: 'straight',
      ...(pEdge.label ? { label: pEdge.label } : {}),
      startHead: pEdge.bidirectional ? 'arrow' : 'none',
      endHead: pEdge.hasArrow ? 'arrow' : 'none',
      ...(pEdge.dashed ? { style: { dash: 'dashed' } } : {}),
      locked: false,
      layerIndex: edges.length,
      points: [],
    };
    edges.push(recomputeEdgePoints(nodesById, draft));
  }

  const board = createBoard({
    id: options.boardId !== undefined ? assertOpaqueId(options.boardId, 'boardId') : idFactory('brd'),
    nodes,
    edges,
    groups,
    source: { kind: 'mermaid-import' },
  });

  return { board, direction, warnings };
}

function sanitizeMermaidId(raw: string, fallbackIndex: number): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `n_${fallbackIndex}_${cleaned}`;
}

function escapeMermaidLabel(text: string): string {
  return text.replace(/"/g, '&quot;').replace(/\r?\n/g, '<br/>');
}

function formatMermaidNode(mmdId: string, node: BoardNode): string {
  const label = `"${escapeMermaidLabel(node.text || node.id)}"`;
  switch (node.kind) {
    case 'roundedRectangle':
      return `${mmdId}(${label})`;
    case 'terminator':
      return `${mmdId}([${label}])`;
    case 'ellipse':
      return `${mmdId}((${label}))`;
    case 'diamond':
      return `${mmdId}{${label}}`;
    case 'hexagon':
      return `${mmdId}{{${label}}}`;
    case 'cylinder':
      return `${mmdId}[(${label})]`;
    case 'parallelogram':
      return `${mmdId}[/${label}/]`;
    default:
      return `${mmdId}[${label}]`;
  }
}

/**
 * Exports a Board as Mermaid flowchart syntax.
 */
export function exportBoardToMermaid(board: Board, options: ExportMermaidOptions = {}): string {
  validateGraph(board);
  const direction = options.direction ?? 'LR';
  const lines: string[] = [`flowchart ${direction}`];

  const mmdIds = new Map<BoardId, string>();
  const usedIds = new Set<string>();
  const sortedNodes = [...board.nodes].sort((a, b) => a.layerIndex - b.layerIndex);
  sortedNodes.forEach((node, idx) => {
    let candidate = sanitizeMermaidId(node.id, idx);
    while (usedIds.has(candidate)) {
      candidate = `${candidate}_${idx}`;
    }
    usedIds.add(candidate);
    mmdIds.set(node.id, candidate);
  });

  const nodesByGroup = new Map<BoardId | null, BoardNode[]>();
  for (const node of sortedNodes) {
    const list = nodesByGroup.get(node.groupId) ?? [];
    list.push(node);
    nodesByGroup.set(node.groupId, list);
  }

  const childGroups = new Map<BoardId | null, BoardGroup[]>();
  for (const group of [...board.groups].sort((a, b) => a.layerIndex - b.layerIndex)) {
    const list = childGroups.get(group.parentGroupId) ?? [];
    list.push(group);
    childGroups.set(group.parentGroupId, list);
  }

  // Emit ungrouped nodes first.
  for (const node of nodesByGroup.get(null) ?? []) {
    lines.push(`  ${formatMermaidNode(mmdIds.get(node.id)!, node)}`);
  }

  const emitGroup = (group: BoardGroup, indent: string): void => {
    const gid = sanitizeMermaidId(group.id, 0);
    const title = group.name ? ` ["${escapeMermaidLabel(group.name)}"]` : '';
    lines.push(`${indent}subgraph ${gid}${title}`);
    for (const node of nodesByGroup.get(group.id) ?? []) {
      lines.push(`${indent}  ${formatMermaidNode(mmdIds.get(node.id)!, node)}`);
    }
    for (const child of childGroups.get(group.id) ?? []) {
      emitGroup(child, `${indent}  `);
    }
    lines.push(`${indent}end`);
  };

  for (const rootGroup of childGroups.get(null) ?? []) {
    emitGroup(rootGroup, '  ');
  }

  for (const edge of [...board.edges].sort((a, b) => a.layerIndex - b.layerIndex)) {
    const from = mmdIds.get(edge.from);
    const to = mmdIds.get(edge.to);
    if (!from || !to) continue;
    const isDashed = edge.style?.dash === 'dashed' || edge.style?.dash === 'dotted';
    const hasStart = edge.startHead !== undefined && edge.startHead !== 'none';
    const hasEnd = edge.endHead !== 'none';
    let arrow = '-->';
    if (isDashed) {
      arrow = hasEnd ? '-.->' : '-.-';
    } else if (hasStart && hasEnd) {
      arrow = '<-->';
    } else if (!hasEnd) {
      arrow = '---';
    }
    const labelPart = edge.label ? `|"${escapeMermaidLabel(edge.label)}"|` : '';
    lines.push(`  ${from} ${arrow}${labelPart} ${to}`);
  }

  return `${lines.join('\n')}\n`;
}
