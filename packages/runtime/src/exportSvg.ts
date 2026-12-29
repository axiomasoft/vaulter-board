import {
  isSafeColor,
  resolveGroupMembers,
  validateGraph,
  type Board,
  type BoardArrowhead,
  type BoardEdge,
  type BoardNode,
  type BoardNodeKind,
} from './graph.ts';

export interface ExportSvgOptions {
  readonly padding?: number;
  readonly background?: string;
  readonly includeGroups?: boolean;
}

export function escapeSvgText(value: string): string {
  return value
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeColor(candidate: string | undefined, fallback: string): string {
  return candidate !== undefined && isSafeColor(candidate) ? candidate : fallback;
}

function dashArray(dash: 'solid' | 'dashed' | 'dotted' | undefined, fallback?: string): string | undefined {
  if (dash === 'dashed') return '6 4';
  if (dash === 'dotted') return '2 3';
  if (dash === 'solid') return undefined;
  return fallback;
}

function defaultFill(kind: BoardNodeKind): string {
  switch (kind) {
    case 'note':
      return '#fef9c3';
    case 'frame':
      return '#f8fafc';
    case 'swimlane':
      return '#f1f5f9';
    case 'container':
      return '#f8fafc';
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

export function buildNodeShapeMarkup(node: BoardNode): string {
  const { width: w, height: h } = node.geometry;
  const fill = safeColor(node.style?.fill, defaultFill(node.kind));
  const stroke = safeColor(
    node.style?.stroke,
    node.kind === 'text' ? 'none' : node.kind === 'unknown' ? '#b45309' : '#253247',
  );
  const strokeWidth = node.style?.strokeWidth ?? (node.kind === 'text' ? 0 : 1.5);
  const dash = dashArray(
    node.style?.dash,
    node.kind === 'unknown' || node.kind === 'container' ? '5 4' : undefined,
  );
  const strokeAttr = `fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${dash ? ` stroke-dasharray="${dash}"` : ''}`;

  switch (node.kind) {
    case 'roundedRectangle':
      return `<rect width="${w}" height="${h}" rx="${Math.min(12, w / 4, h / 4)}" ${strokeAttr}/>`;
    case 'terminator':
      return `<rect width="${w}" height="${h}" rx="${Math.min(w, h) / 2}" ${strokeAttr}/>`;
    case 'ellipse':
      return `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" ${strokeAttr}/>`;
    case 'diamond':
      return `<polygon points="${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}" ${strokeAttr}/>`;
    case 'parallelogram': {
      const skew = Math.min(w * 0.2, 24);
      return `<polygon points="${skew},0 ${w},0 ${w - skew},${h} 0,${h}" ${strokeAttr}/>`;
    }
    case 'hexagon': {
      const inset = Math.min(w * 0.22, 24);
      return `<polygon points="${inset},0 ${w - inset},0 ${w},${h / 2} ${w - inset},${h} ${inset},${h} 0,${h / 2}" ${strokeAttr}/>`;
    }
    case 'triangle':
      return `<polygon points="${w / 2},0 ${w},${h} 0,${h}" ${strokeAttr}/>`;
    case 'cylinder': {
      const ry = Math.min(h * 0.16, 14);
      const body = `M 0 ${ry} L 0 ${h - ry} A ${w / 2} ${ry} 0 0 0 ${w} ${h - ry} L ${w} ${ry} A ${w / 2} ${ry} 0 0 0 0 ${ry} Z`;
      const top = `<ellipse cx="${w / 2}" cy="${ry}" rx="${w / 2}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
      return `<path d="${body}" ${strokeAttr}/>${top}`;
    }
    case 'document': {
      const wave = Math.min(h * 0.15, 14);
      const d = `M 0 0 L ${w} 0 L ${w} ${h - wave} Q ${w * 0.75} ${h - wave * 2} ${w / 2} ${h - wave} T 0 ${h - wave} Z`;
      return `<path d="${d}" ${strokeAttr}/>`;
    }
    case 'cloud': {
      const d =
        `M ${w * 0.25} ${h * 0.8} ` +
        `C ${w * 0.05} ${h * 0.8}, ${w * 0.02} ${h * 0.5}, ${w * 0.18} ${h * 0.45} ` +
        `C ${w * 0.15} ${h * 0.2}, ${w * 0.42} ${h * 0.1}, ${w * 0.55} ${h * 0.25} ` +
        `C ${w * 0.7} ${h * 0.1}, ${w * 0.92} ${h * 0.25}, ${w * 0.85} ${h * 0.48} ` +
        `C ${w * 0.98} ${h * 0.55}, ${w * 0.94} ${h * 0.8}, ${w * 0.76} ${h * 0.8} Z`;
      return `<path d="${d}" ${strokeAttr}/>`;
    }
    case 'note': {
      const fold = Math.min(16, w * 0.2, h * 0.2);
      const d = `M 0 0 L ${w - fold} 0 L ${w} ${fold} L ${w} ${h} L 0 ${h} Z`;
      const corner = `M ${w - fold} 0 L ${w - fold} ${fold} L ${w} ${fold}`;
      return `<path d="${d}" ${strokeAttr}/><path d="${corner}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
    }
    case 'frame': {
      const header = Math.min(28, h * 0.3);
      return (
        `<rect width="${w}" height="${h}" rx="6" ${strokeAttr}/>` +
        `<line x1="0" y1="${header}" x2="${w}" y2="${header}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
      );
    }
    case 'swimlane': {
      const band = Math.min(32, h * 0.3);
      return (
        `<rect width="${w}" height="${h}" ${strokeAttr}/>` +
        `<rect width="${w}" height="${band}" fill="#e2e8f0" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
      );
    }
    case 'comment': {
      const tail = Math.min(12, h * 0.25);
      const bodyH = Math.max(0, h - tail);
      const d = `M 8 0 H ${w - 8} Q ${w} 0 ${w} 8 V ${bodyH - 8} Q ${w} ${bodyH} ${w - 8} ${bodyH} H 24 L 10 ${h} L 14 ${bodyH} H 8 Q 0 ${bodyH} 0 ${bodyH - 8} V 8 Q 0 0 8 0 Z`;
      return `<path d="${d}" ${strokeAttr}/>`;
    }
    case 'image':
      return (
        `<rect width="${w}" height="${h}" rx="4" ${strokeAttr}/>` +
        `<line x1="0" y1="0" x2="${w}" y2="${h}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.35"/>` +
        `<line x1="${w}" y1="0" x2="0" y2="${h}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.35"/>`
      );
    case 'text':
      return `<rect width="${w}" height="${h}" fill="none" stroke="none"/>`;
    case 'container':
      return `<rect width="${w}" height="${h}" rx="8" ${strokeAttr}/>`;
    case 'unknown':
    case 'rectangle':
    default:
      return `<rect width="${w}" height="${h}" ${strokeAttr}/>`;
  }
}

export function buildEdgePathData(edge: BoardEdge): string {
  if (edge.points.length < 2) return '';
  if (edge.routing === 'curved' && edge.points.length === 3) {
    const [start, ctrl, end] = edge.points;
    return `M ${start.x} ${start.y} Q ${ctrl.x} ${ctrl.y} ${end.x} ${end.y}`;
  }
  const [first, ...rest] = edge.points;
  return `M ${first.x} ${first.y} ${rest.map((pt) => `L ${pt.x} ${pt.y}`).join(' ')}`;
}

function markerRef(head: BoardArrowhead | undefined, isStart: boolean): string {
  if (!head || head === 'none') return '';
  const attr = isStart ? 'marker-start' : 'marker-end';
  return ` ${attr}="url(#vb-${head})"`;
}

/**
 * Exports a Board as standalone, XSS-safe SVG markup covering all 19 node kinds,
 * curved/elbow/straight edges, arrowheads, labels, and group outlines.
 */
export function exportBoardToSvg(board: Board, options: ExportSvgOptions = {}): string {
  validateGraph(board);
  const pad = options.padding ?? 40;
  const bg = safeColor(options.background, '#ffffff');
  const includeGroups = options.includeGroups ?? true;

  let minX = 0;
  let minY = 0;
  let maxX = 800;
  let maxY = 600;
  if (board.nodes.length > 0) {
    minX = Math.min(...board.nodes.map((n) => n.geometry.x));
    minY = Math.min(...board.nodes.map((n) => n.geometry.y));
    maxX = Math.max(...board.nodes.map((n) => n.geometry.x + n.geometry.width));
    maxY = Math.max(...board.nodes.map((n) => n.geometry.y + n.geometry.height));
  }
  const vbX = minX - pad;
  const vbY = minY - pad;
  const vbW = Math.max(200, maxX - minX + pad * 2);
  const vbH = Math.max(200, maxY - minY + pad * 2);

  const defs =
    '<defs>' +
    '<marker id="vb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
    '<path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="#253247" stroke-width="1.6"/>' +
    '</marker>' +
    '<marker id="vb-triangle" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
    '<polygon points="0,1 10,5 0,9" fill="#253247"/>' +
    '</marker>' +
    '<marker id="vb-diamond" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="8" markerHeight="8" orient="auto-start-reverse">' +
    '<polygon points="1,6 6,1 11,6 6,11" fill="#ffffff" stroke="#253247" stroke-width="1.5"/>' +
    '</marker>' +
    '<marker id="vb-circle" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto">' +
    '<circle cx="5" cy="5" r="3.5" fill="#ffffff" stroke="#253247" stroke-width="1.5"/>' +
    '</marker>' +
    '</defs>';

  const nodesById = new Map(board.nodes.map((n) => [n.id, n]));
  const groupMarkup: string[] = [];
  if (includeGroups) {
    const sortedGroups = [...board.groups].sort((a, b) => a.layerIndex - b.layerIndex);
    for (const group of sortedGroups) {
      const expanded = resolveGroupMembers(board, group.id);
      const memberNodes = [...expanded.nodeIds]
        .map((id) => nodesById.get(id))
        .filter((n): n is BoardNode => n !== undefined);
      if (memberNodes.length === 0) continue;
      const gx1 = Math.min(...memberNodes.map((n) => n.geometry.x)) - 12;
      const gy1 = Math.min(...memberNodes.map((n) => n.geometry.y)) - 12;
      const gx2 = Math.max(...memberNodes.map((n) => n.geometry.x + n.geometry.width)) + 12;
      const gy2 = Math.max(...memberNodes.map((n) => n.geometry.y + n.geometry.height)) + 12;
      const label = group.name
        ? `<text x="${gx1 + 8}" y="${gy1 - 4}" font-size="11" fill="#475569">${escapeSvgText(group.name)}</text>`
        : '';
      groupMarkup.push(
        `<g data-group-id="${escapeSvgText(group.id)}">` +
          `<rect x="${gx1}" y="${gy1}" width="${gx2 - gx1}" height="${gy2 - gy1}" rx="8" fill="none" stroke="#64748b" stroke-width="1.25" stroke-dasharray="6 4"/>` +
          label +
          '</g>',
      );
    }
  }

  const sortedEdges = [...board.edges].sort((a, b) => a.layerIndex - b.layerIndex);
  const edgeMarkup = sortedEdges.map((edge) => {
    const d = buildEdgePathData(edge);
    const stroke = safeColor(edge.style?.stroke, '#253247');
    const strokeWidth = edge.style?.strokeWidth ?? 2;
    const dash = dashArray(edge.style?.dash);
    const startRef = markerRef(edge.startHead, true);
    const endRef = markerRef(edge.endHead ?? 'arrow', false);
    const midPt = edge.points[Math.floor(edge.points.length / 2)] ?? edge.points[0];
    const label =
      edge.label && midPt
        ? `<text x="${midPt.x}" y="${midPt.y - 6}" text-anchor="middle" font-size="11" fill="#1e293b">${escapeSvgText(edge.label)}</text>`
        : '';
    return (
      `<g data-edge-id="${escapeSvgText(edge.id)}">` +
      `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash ? ` stroke-dasharray="${dash}"` : ''}${startRef}${endRef}/>` +
      label +
      '</g>'
    );
  });

  const sortedNodes = [...board.nodes].sort((a, b) => a.layerIndex - b.layerIndex);
  const nodeMarkup = sortedNodes.map((node) => {
    const { x, y, width: w, height: h, rotation } = node.geometry;
    const opacityAttr = node.style?.opacity !== undefined ? ` opacity="${node.style.opacity}"` : '';
    const textColor = safeColor(node.style?.textColor, '#1f2937');
    const fontSize = node.style?.fontSize ?? 12;
    const textY = node.kind === 'frame' || node.kind === 'swimlane' ? 16 : h / 2;
    const lines = node.text.split('\n');
    const textBody =
      lines.length <= 1
        ? escapeSvgText(node.text)
        : lines
            .map((line, i) => `<tspan x="${w / 2}" dy="${i === 0 ? 0 : fontSize * 1.25}">${escapeSvgText(line)}</tspan>`)
            .join('');
    return (
      `<g data-node-id="${escapeSvgText(node.id)}" data-node-kind="${node.kind}" transform="translate(${x}, ${y}) rotate(${rotation}, ${w / 2}, ${h / 2})"${opacityAttr}>` +
      buildNodeShapeMarkup(node) +
      `<text x="${w / 2}" y="${textY}" text-anchor="middle" dominant-baseline="middle" font-family="system-ui, sans-serif" font-size="${fontSize}" fill="${textColor}">${textBody}</text>` +
      '</g>'
    );
  });

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${vbW}" height="${vbH}" role="img" aria-label="Vaulter Board Diagram">` +
    defs +
    `<rect x="${vbX}" y="${vbY}" width="${vbW}" height="${vbH}" fill="${bg}"/>` +
    `<g class="vaulter-board-groups">${groupMarkup.join('')}</g>` +
    `<g class="vaulter-board-edges">${edgeMarkup.join('')}</g>` +
    `<g class="vaulter-board-nodes">${nodeMarkup.join('')}</g>` +
    '</svg>'
  );
}
