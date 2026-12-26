import { deflateSync } from 'fflate';
import {
  nodeCenter,
  validateGraph,
  type Board,
  type BoardEdge,
  type BoardId,
  type BoardNode,
  type BoardNodeKind,
} from './graph.ts';
import { crc32 } from './sha256.ts';

const PX_PER_INCH = 96;
const MAIN_NS = 'http://schemas.microsoft.com/office/visio/2012/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const VISIO_REL = 'http://schemas.microsoft.com/visio/2010/relationships';
const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export interface WriteVsdxOptions {
  readonly pageName?: string;
  readonly compress?: boolean;
}

const KIND_TO_MASTER: Readonly<Record<BoardNodeKind, { readonly id: string; readonly name: string }>> = {
  rectangle: { id: '1', name: 'Process' },
  roundedRectangle: { id: '2', name: 'Rounded Rectangle' },
  ellipse: { id: '3', name: 'Ellipse' },
  diamond: { id: '4', name: 'Decision' },
  terminator: { id: '5', name: 'Terminator' },
  parallelogram: { id: '6', name: 'Data' },
  document: { id: '7', name: 'Document' },
  cylinder: { id: '8', name: 'Database' },
  hexagon: { id: '9', name: 'Preparation' },
  triangle: { id: '10', name: 'Triangle' },
  cloud: { id: '11', name: 'Cloud' },
  swimlane: { id: '12', name: 'Swimlane' },
  container: { id: '13', name: 'Container' },
  note: { id: '14', name: 'Sticky Note' },
  text: { id: '15', name: 'Text' },
  frame: { id: '16', name: 'Frame' },
  comment: { id: '17', name: 'Comment' },
  image: { id: '18', name: 'Image' },
  unknown: { id: '19', name: 'Unknown' },
};

function escapeXml(value: string): string {
  return value
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmtNum(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1e6) / 1e6;
  return String(rounded === 0 ? 0 : rounded);
}

function toInches(px: number): number {
  return px / PX_PER_INCH;
}

function buildZipArchive(
  entries: readonly { readonly name: string; readonly data: string; readonly compress: boolean }[],
): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const raw = enc.encode(entry.data);
    const method = entry.compress ? 8 : 0;
    const payload = entry.compress ? deflateSync(raw) : raw;
    const checksum = crc32(raw);

    const lfh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lfh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(lfh, 30).set(nameBytes);
    localParts.push(new Uint8Array(lfh), payload);

    const cdh = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cdh);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(cdh, 46).set(nameBytes);
    cdParts.push(new Uint8Array(cdh));

    offset += lfh.byteLength + payload.length;
  }

  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const all = [...localParts, ...cdParts, new Uint8Array(eocd)];
  const total = all.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of all) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function serializeNodeShape(
  node: BoardNode,
  numericId: number,
  pageHeightIn: number,
  offsetX: number,
  offsetY: number,
): string {
  const master = KIND_TO_MASTER[node.kind];
  const wIn = Math.max(0.01, toInches(node.geometry.width));
  const hIn = Math.max(0.01, toInches(node.geometry.height));
  const pinX = toInches(node.geometry.x - offsetX) + wIn / 2;
  const pinY = pageHeightIn - (toInches(node.geometry.y - offsetY) + hIn / 2);
  const angleRad = (-node.geometry.rotation * Math.PI) / 180;
  const fillCell =
    node.kind === 'text'
      ? '<Cell N="FillPattern" V="0"/><Cell N="LinePattern" V="0"/>'
      : '';
  const textXml = node.text ? `<Text>${escapeXml(node.text)}</Text>` : '';

  return (
    `<Shape ID="${numericId}" NameU="${escapeXml(master.name)}.${numericId}" Master="${master.id}">` +
    `<Cell N="PinX" V="${fmtNum(pinX)}"/>` +
    `<Cell N="PinY" V="${fmtNum(pinY)}"/>` +
    `<Cell N="Width" V="${fmtNum(wIn)}"/>` +
    `<Cell N="Height" V="${fmtNum(hIn)}"/>` +
    `<Cell N="Angle" V="${fmtNum(angleRad)}"/>` +
    fillCell +
    textXml +
    '</Shape>'
  );
}

function serializeConnectorShape(
  edge: BoardEdge,
  numericId: number,
  nodesById: ReadonlyMap<BoardId, BoardNode>,
  pageHeightIn: number,
  offsetX: number,
  offsetY: number,
): string {
  const fromNode = nodesById.get(edge.from);
  const toNode = nodesById.get(edge.to);
  const start = edge.points[0] ?? (fromNode ? nodeCenter(fromNode.geometry) : { x: 0, y: 0 });
  const end = edge.points[edge.points.length - 1] ?? (toNode ? nodeCenter(toNode.geometry) : { x: 0, y: 0 });
  const beginX = toInches(start.x - offsetX);
  const beginY = pageHeightIn - toInches(start.y - offsetY);
  const endX = toInches(end.x - offsetX);
  const endY = pageHeightIn - toInches(end.y - offsetY);
  const textXml = edge.label ? `<Text>${escapeXml(edge.label)}</Text>` : '';

  return (
    `<Shape ID="${numericId}" NameU="Dynamic connector.${numericId}">` +
    `<Cell N="BeginX" V="${fmtNum(beginX)}"/>` +
    `<Cell N="BeginY" V="${fmtNum(beginY)}"/>` +
    `<Cell N="EndX" V="${fmtNum(endX)}"/>` +
    `<Cell N="EndY" V="${fmtNum(endY)}"/>` +
    textXml +
    '</Shape>'
  );
}

/**
 * Serializes a validated Board into a standards-compliant, browser-safe Visio .vsdx archive.
 */
export function writeVsdx(board: Board, options: WriteVsdxOptions = {}): Uint8Array {
  validateGraph(board);
  const compress = options.compress ?? true;
  const pageName = options.pageName ?? 'Page-1';

  let minX = 0;
  let minY = 0;
  let maxX = 11 * PX_PER_INCH;
  let maxY = 8.5 * PX_PER_INCH;
  if (board.nodes.length > 0) {
    minX = Math.min(...board.nodes.map((n) => n.geometry.x));
    minY = Math.min(...board.nodes.map((n) => n.geometry.y));
    maxX = Math.max(...board.nodes.map((n) => n.geometry.x + n.geometry.width));
    maxY = Math.max(...board.nodes.map((n) => n.geometry.y + n.geometry.height));
  }
  const margin = 48;
  const offsetX = Math.min(0, minX - margin);
  const offsetY = Math.min(0, minY - margin);
  const pageWidthPx = Math.max(8.5 * PX_PER_INCH, maxX - offsetX + margin);
  const pageHeightPx = Math.max(6 * PX_PER_INCH, maxY - offsetY + margin);
  const pageWidthIn = toInches(pageWidthPx);
  const pageHeightIn = toInches(pageHeightPx);

  const sortedNodes = [...board.nodes].sort((a, b) => a.layerIndex - b.layerIndex);
  const sortedEdges = [...board.edges].sort((a, b) => a.layerIndex - b.layerIndex);
  const nodesById = new Map(sortedNodes.map((n) => [n.id, n]));

  let nextId = 1;
  const nodeNumericIds = new Map<BoardId, number>();
  const shapeXmlParts: string[] = [];

  for (const node of sortedNodes) {
    const numId = nextId++;
    nodeNumericIds.set(node.id, numId);
    shapeXmlParts.push(serializeNodeShape(node, numId, pageHeightIn, offsetX, offsetY));
  }

  const connectsXmlParts: string[] = [];
  for (const edge of sortedEdges) {
    const connId = nextId++;
    shapeXmlParts.push(serializeConnectorShape(edge, connId, nodesById, pageHeightIn, offsetX, offsetY));
    const fromNum = nodeNumericIds.get(edge.from);
    const toNum = nodeNumericIds.get(edge.to);
    if (fromNum !== undefined && toNum !== undefined) {
      connectsXmlParts.push(
        `<Connect FromSheet="${connId}" FromCell="BeginX" FromPart="9" ToSheet="${fromNum}" ToCell="PinX" ToPart="3"/>`,
        `<Connect FromSheet="${connId}" FromCell="EndX" FromPart="12" ToSheet="${toNum}" ToCell="PinX" ToPart="3"/>`,
      );
    }
  }

  const mastersXml =
    XML_HEADER +
    `<Masters xmlns="${MAIN_NS}">` +
    Object.values(KIND_TO_MASTER)
      .map((m) => `<Master ID="${m.id}" NameU="${escapeXml(m.name)}" Name="${escapeXml(m.name)}"/>`)
      .join('') +
    '</Masters>';

  const contentTypesXml =
    XML_HEADER +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>' +
    '<Override PartName="/visio/masters/masters.xml" ContentType="application/vnd.ms-visio.masters+xml"/>' +
    '<Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>' +
    '<Override PartName="/visio/pages/page1.xml" ContentType="application/vnd.ms-visio.page+xml"/>' +
    '</Types>';

  const rootRelsXml =
    XML_HEADER +
    `<Relationships xmlns="${PKG_REL_NS}">` +
    `<Relationship Id="rId1" Type="${VISIO_REL}/document" Target="visio/document.xml"/>` +
    '</Relationships>';

  const documentXml = XML_HEADER + `<VisioDocument xmlns="${MAIN_NS}"/>`;

  const docRelsXml =
    XML_HEADER +
    `<Relationships xmlns="${PKG_REL_NS}">` +
    `<Relationship Id="rId1" Type="${VISIO_REL}/pages" Target="pages/pages.xml"/>` +
    `<Relationship Id="rId2" Type="${VISIO_REL}/masters" Target="masters/masters.xml"/>` +
    '</Relationships>';

  const pagesXml =
    XML_HEADER +
    `<Pages xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">` +
    `<Page ID="1" Name="${escapeXml(pageName)}" NameU="${escapeXml(pageName)}">` +
    `<PageSheet><Cell N="PageWidth" V="${fmtNum(pageWidthIn)}"/><Cell N="PageHeight" V="${fmtNum(pageHeightIn)}"/><Cell N="PageScale" V="1"/><Cell N="DrawingScale" V="1"/></PageSheet>` +
    '<Rel r:id="rId1"/>' +
    '</Page></Pages>';

  const pageRelsXml =
    XML_HEADER +
    `<Relationships xmlns="${PKG_REL_NS}">` +
    `<Relationship Id="rId1" Type="${VISIO_REL}/page" Target="page1.xml"/>` +
    '</Relationships>';

  const page1Xml =
    XML_HEADER +
    `<PageContents xmlns="${MAIN_NS}">` +
    `<Shapes>${shapeXmlParts.join('')}</Shapes>` +
    (connectsXmlParts.length > 0 ? `<Connects>${connectsXmlParts.join('')}</Connects>` : '') +
    '</PageContents>';

  return buildZipArchive([
    { name: '[Content_Types].xml', data: contentTypesXml, compress },
    { name: '_rels/.rels', data: rootRelsXml, compress },
    { name: 'visio/document.xml', data: documentXml, compress },
    { name: 'visio/_rels/document.xml.rels', data: docRelsXml, compress },
    { name: 'visio/masters/masters.xml', data: mastersXml, compress },
    { name: 'visio/pages/pages.xml', data: pagesXml, compress },
    { name: 'visio/pages/_rels/pages.xml.rels', data: pageRelsXml, compress },
    { name: 'visio/pages/page1.xml', data: page1Xml, compress },
  ]);
}
