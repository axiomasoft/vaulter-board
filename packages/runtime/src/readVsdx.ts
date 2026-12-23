import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import {
  assertOpaqueId,
  createBoard,
  createOpaqueId,
  recomputeEdgePoints,
  validateGraph,
  type Board,
  type BoardEdge,
  type BoardId,
  type BoardNode,
  type BoardNodeKind,
  type Point,
} from './graph.ts';

const PX_PER_INCH = 96;
const MAX_MAGNITUDE = 1e5;

export type VsdxErrorCode =
  | 'not-vsdx'
  | 'invalid-zip'
  | 'zip-limit'
  | 'unsafe-path'
  | 'unsupported-compression'
  | 'missing-part'
  | 'invalid-xml';

export class VsdxError extends Error {
  readonly code: VsdxErrorCode;

  constructor(code: VsdxErrorCode, message: string) {
    super(message);
    this.name = 'VsdxError';
    this.code = code;
  }
}

export interface VsdxLimits {
  readonly maxPages: number;
  readonly maxShapesPerPage: number;
  readonly maxDepth: number;
  readonly maxTextLength: number;
  readonly maxXmlBytes: number;
  readonly maxZipParts: number;
  readonly maxZipPartBytes: number;
  readonly maxZipTotalBytes: number;
}

export const DEFAULT_VSDX_LIMITS: VsdxLimits = {
  maxPages: 200,
  maxShapesPerPage: 5000,
  maxDepth: 32,
  maxTextLength: 20000,
  maxXmlBytes: 32 * 1024 * 1024,
  maxZipParts: 5000,
  maxZipPartBytes: 64 * 1024 * 1024,
  maxZipTotalBytes: 512 * 1024 * 1024,
};

export type ImportLossCode =
  | 'unknown-shape'
  | 'unsupported-foreign-data'
  | 'pages-truncated'
  | 'shapes-truncated'
  | 'depth-truncated'
  | 'text-truncated'
  | 'page-unreadable'
  | 'master-unreadable'
  | 'dangling-connector'
  | 'duplicate-shape-id';

export interface ImportLoss {
  readonly code: ImportLossCode;
  readonly page: string;
  readonly pageId: string;
  readonly shapeId?: string;
  readonly shapeName?: string;
  readonly masterName?: string | null;
  readonly message: string;
}

export interface VisioShapeSummary {
  readonly id: string;
  readonly name: string;
  readonly masterName: string | null;
  readonly kind: BoardNodeKind;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly text: string;
  readonly layerIndex: number;
  readonly parentId: string | null;
}

export interface VisioConnectorSummary {
  readonly id: string;
  readonly name: string;
  readonly begin: Point;
  readonly end: Point;
  readonly beginShapeId: string | null;
  readonly endShapeId: string | null;
  readonly text: string;
  readonly layerIndex: number;
}

export interface VisioPage {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly shapes: readonly VisioShapeSummary[];
  readonly connectors: readonly VisioConnectorSummary[];
}

export interface VisioDocument {
  readonly pages: readonly VisioPage[];
  readonly losses: readonly ImportLoss[];
}

export interface ReadVsdxOptions {
  readonly limits?: Partial<VsdxLimits>;
  readonly inflateRaw?: (compressed: Uint8Array, maxOutputLength: number) => Uint8Array;
}

export interface ImportVsdxOptions extends ReadVsdxOptions {
  readonly boardId?: string;
  readonly idFactory?: (prefix: string) => BoardId;
}

export interface ImportVsdxResult {
  readonly document: VisioDocument;
  readonly board: Board;
  readonly losses: readonly ImportLoss[];
  readonly sourceIdMap: ReadonlyMap<string, BoardId>;
  readonly source: {
    readonly byteLength: number;
    readonly sha256: string;
    readonly readOnly: true;
    readonly mutatesOriginal: false;
  };
}

interface XmlNode {
  readonly name: string;
  readonly attrs: Record<string, string>;
  readonly children: XmlNode[];
  readonly text?: string;
}

const TEXT_NODE = '#text';

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function normalizeZipPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned === '' || cleaned.includes('\0')) {
    throw new VsdxError('unsafe-path', `Unsafe zip entry path: "${raw}"`);
  }
  const parts: string[] = [];
  for (const seg of cleaned.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      throw new VsdxError('unsafe-path', `Path traversal in zip entry: "${raw}"`);
    }
    parts.push(seg);
  }
  if (parts.length === 0) {
    throw new VsdxError('unsafe-path', `Unsafe zip entry path: "${raw}"`);
  }
  return parts.join('/');
}

function resolveZipTarget(basePart: string, target: string): string {
  if (target.startsWith('/')) return normalizeZipPath(target);
  const slash = basePart.lastIndexOf('/');
  const dir = slash >= 0 ? basePart.slice(0, slash) : '';
  const combined = dir ? `${dir}/${target}` : target;
  const resolved: string[] = [];
  for (const seg of combined.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (resolved.length === 0) {
        throw new VsdxError('unsafe-path', `Relationship target escapes archive root: "${target}"`);
      }
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.join('/');
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

const textDecoder = new TextDecoder('utf-8');

class BoundedZip {
  private readonly bytes: Uint8Array;
  private readonly entries: Map<string, ZipEntry>;
  private readonly limits: VsdxLimits;
  private readonly inflateRaw: (compressed: Uint8Array, maxOutputLength: number) => Uint8Array;
  private extractedTotal = 0;

  constructor(
    bytes: Uint8Array,
    entries: Map<string, ZipEntry>,
    limits: VsdxLimits,
    inflateRaw: (compressed: Uint8Array, maxOutputLength: number) => Uint8Array,
  ) {
    this.bytes = bytes;
    this.entries = entries;
    this.limits = limits;
    this.inflateRaw = inflateRaw;
  }

  static open(
    bytes: Uint8Array,
    limits: VsdxLimits,
    inflateRaw: (compressed: Uint8Array, maxOutputLength: number) => Uint8Array,
  ): BoundedZip {
    if (bytes.length < 22) {
      throw new VsdxError('invalid-zip', 'Input is too small to be a zip archive');
    }

    const maxScan = Math.min(bytes.length, 65557);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= bytes.length - maxScan; i--) {
      if (readUint32LE(bytes, i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) {
      throw new VsdxError('invalid-zip', 'Zip end-of-central-directory record not found');
    }

    const totalEntries = readUint16LE(bytes, eocd + 10);
    const cdSize = readUint32LE(bytes, eocd + 12);
    const cdOffset = readUint32LE(bytes, eocd + 16);

    if (totalEntries > limits.maxZipParts) {
      throw new VsdxError('zip-limit', `Zip entry count ${totalEntries} exceeds limit ${limits.maxZipParts}`);
    }
    if (cdOffset + cdSize > bytes.length) {
      throw new VsdxError('invalid-zip', 'Central directory extends past end of file');
    }

    const entries = new Map<string, ZipEntry>();
    let pos = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
      if (pos + 46 > bytes.length || readUint32LE(bytes, pos) !== 0x02014b50) {
        throw new VsdxError('invalid-zip', 'Invalid central directory header');
      }
      const method = readUint16LE(bytes, pos + 10);
      const compressedSize = readUint32LE(bytes, pos + 20);
      const uncompressedSize = readUint32LE(bytes, pos + 24);
      const nameLen = readUint16LE(bytes, pos + 28);
      const extraLen = readUint16LE(bytes, pos + 30);
      const commentLen = readUint16LE(bytes, pos + 32);
      const localHeaderOffset = readUint32LE(bytes, pos + 42);
      if (pos + 46 + nameLen > bytes.length) {
        throw new VsdxError('invalid-zip', 'Truncated zip entry name');
      }
      const rawName = textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      if (!rawName.endsWith('/')) {
        const name = normalizeZipPath(rawName);
        if (uncompressedSize > limits.maxZipPartBytes) {
          throw new VsdxError(
            'zip-limit',
            `Entry "${name}" uncompressed size ${uncompressedSize} exceeds limit ${limits.maxZipPartBytes}`,
          );
        }
        entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }

    return new BoundedZip(bytes, entries, limits, inflateRaw);
  }

  readBytes(part: string): Uint8Array | null {
    const key = normalizeZipPath(part);
    const entry = this.entries.get(key);
    if (!entry) return null;

    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > this.bytes.length || readUint32LE(this.bytes, lfh) !== 0x04034b50) {
      throw new VsdxError('invalid-zip', `Invalid local file header for "${key}"`);
    }
    const nameLen = readUint16LE(this.bytes, lfh + 26);
    const extraLen = readUint16LE(this.bytes, lfh + 28);
    const dataStart = lfh + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > this.bytes.length) {
      throw new VsdxError('invalid-zip', `Compressed data truncated for "${key}"`);
    }

    const compressed = this.bytes.subarray(dataStart, dataEnd);
    let out: Uint8Array;
    if (entry.method === 0) {
      out = compressed.slice();
    } else if (entry.method === 8) {
      try {
        out = this.inflateRaw(compressed, this.limits.maxZipPartBytes);
      } catch {
        throw new VsdxError('zip-limit', `Failed to inflate "${key}" within size limit ${this.limits.maxZipPartBytes}`);
      }
    } else {
      throw new VsdxError('unsupported-compression', `Unsupported zip compression method ${entry.method} in "${key}"`);
    }

    if (out.length > this.limits.maxZipPartBytes) {
      throw new VsdxError('zip-limit', `Inflated entry "${key}" exceeds maxZipPartBytes`);
    }
    this.extractedTotal += out.length;
    if (this.extractedTotal > this.limits.maxZipTotalBytes) {
      throw new VsdxError('zip-limit', `Extracted archive size exceeds maxZipTotalBytes`);
    }
    return out;
  }

  readXml(part: string): XmlNode | null {
    const raw = this.readBytes(part);
    if (!raw) return null;
    if (raw.length > this.limits.maxXmlBytes) {
      throw new VsdxError('zip-limit', `XML part "${part}" exceeds maxXmlBytes ${this.limits.maxXmlBytes}`);
    }
    return parseXml(textDecoder.decode(raw));
  }

  readRels(part: string): { id: string; type: string; target: string }[] {
    const relsPath = part === ''
      ? '_rels/.rels'
      : (() => {
          const slash = part.lastIndexOf('/');
          const dir = slash >= 0 ? part.slice(0, slash + 1) : '';
          const file = slash >= 0 ? part.slice(slash + 1) : part;
          return `${dir}_rels/${file}.rels`;
        })();
    const root = this.readXml(relsPath);
    if (!root) return [];
    const rels: { id: string; type: string; target: string }[] = [];
    for (const node of childrenNamed(root, 'Relationship')) {
      const id = node.attrs.Id ?? '';
      const type = node.attrs.Type ?? '';
      const rawTarget = node.attrs.Target ?? '';
      const mode = (node.attrs.TargetMode ?? '').toLowerCase();
      if (!rawTarget || mode === 'external') continue;
      rels.push({
        id,
        type,
        target: resolveZipTarget(part, rawTarget),
      });
    }
    return rels;
  }
}

function decodeXmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, ent: string) => {
    switch (ent) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        if (ent.startsWith('#x')) {
          const code = Number.parseInt(ent.slice(2), 16);
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
        }
        if (ent.startsWith('#')) {
          const code = Number.parseInt(ent.slice(1), 10);
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
        }
        return match;
      }
    }
  });
}

function localName(tag: string): string {
  const colon = tag.indexOf(':');
  return colon >= 0 ? tag.slice(colon + 1) : tag;
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    attrs[localName(match[1])] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function parseXml(xml: string, maxDepth = 128): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let pos = 0;

  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      const tail = xml.slice(pos);
      if (tail) stack[stack.length - 1].children.push({ name: TEXT_NODE, attrs: {}, children: [], text: decodeXmlEntities(tail) });
      break;
    }
    if (lt > pos) {
      const text = xml.slice(pos, lt);
      if (text) {
        stack[stack.length - 1].children.push({ name: TEXT_NODE, attrs: {}, children: [], text: decodeXmlEntities(text) });
      }
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) throw new VsdxError('invalid-xml', 'Unterminated XML comment');
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new VsdxError('invalid-xml', 'Unterminated CDATA section');
      stack[stack.length - 1].children.push({ name: TEXT_NODE, attrs: {}, children: [], text: xml.slice(lt + 9, end) });
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) throw new VsdxError('invalid-xml', 'Unterminated processing instruction');
      pos = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      // Reject DTD / ENTITY declarations safely (no XXE expansion).
      throw new VsdxError('invalid-xml', 'DTD and entity declarations are not permitted');
    }

    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) throw new VsdxError('invalid-xml', 'Unterminated XML tag');

    const inner = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (inner.startsWith('/')) {
      const closeName = localName(inner.slice(1).trim());
      if (stack.length <= 1 || stack[stack.length - 1].name !== closeName) {
        throw new VsdxError('invalid-xml', `Mismatched closing tag </${closeName}>`);
      }
      stack.pop();
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const content = selfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = content.search(/\s/);
    const rawTag = spaceIdx >= 0 ? content.slice(0, spaceIdx) : content;
    const attrStr = spaceIdx >= 0 ? content.slice(spaceIdx + 1) : '';
    const node: XmlNode = {
      name: localName(rawTag),
      attrs: attrStr ? parseAttributes(attrStr) : {},
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      if (stack.length > maxDepth) {
        throw new VsdxError('invalid-xml', `XML nesting exceeds limit ${maxDepth}`);
      }
      stack.push(node);
    }
  }

  if (stack.length !== 1) {
    throw new VsdxError('invalid-xml', 'Unclosed XML elements');
  }
  const firstElement = root.children.find((ch) => ch.name !== TEXT_NODE);
  if (!firstElement) {
    throw new VsdxError('invalid-xml', 'XML document has no root element');
  }
  return firstElement;
}

function child(parent: XmlNode | undefined, name: string): XmlNode | undefined {
  return parent?.children.find((ch) => ch.name === name);
}

function childrenNamed(parent: XmlNode | undefined, name: string): XmlNode[] {
  if (!parent) return [];
  return parent.children.filter((ch) => ch.name === name);
}

function num(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(-MAX_MAGNITUDE, Math.min(MAX_MAGNITUDE, parsed));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function cellsOf(node: XmlNode | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const cell of childrenNamed(node, 'Cell')) {
    if (cell.attrs.N) map.set(cell.attrs.N, cell.attrs.V ?? '');
  }
  return map;
}

function textOfNode(node: XmlNode | undefined): string {
  if (!node) return '';
  let out = '';
  for (const ch of node.children) {
    if (ch.name === TEXT_NODE) out += ch.text ?? '';
    else if (ch.name === 'fld') out += textOfNode(ch);
  }
  return out.replace(/\r\n?|[\u2028\u2029\v]/g, '\n').replace(/\n+$/, '');
}

const NAME_KINDS: readonly [RegExp, BoardNodeKind][] = [
  [/swimlane|functional band/, 'swimlane'],
  [/container/, 'container'],
  [/decision|diamond/, 'diamond'],
  [/terminator|start\/end|start-end/, 'terminator'],
  [/database|data ?store|cylinder|direct data/, 'cylinder'],
  [/^data$|parallelogram|input\/output/, 'parallelogram'],
  [/document/, 'document'],
  [/hexagon|preparation/, 'hexagon'],
  [/triangle/, 'triangle'],
  [/cloud/, 'cloud'],
  [/rounded/, 'roundedRectangle'],
  [/ellipse|circle|oval/, 'ellipse'],
  [/process|rectangle|square|\bbox\b/, 'rectangle'],
];

function classifyShapeKind(
  shapeNode: XmlNode,
  masterName: string | null,
  cells: ReadonlyMap<string, string>,
  text: string,
): BoardNodeKind {
  const shapeType = shapeNode.attrs.Type ?? '';
  if (shapeType === 'Foreign' || child(shapeNode, 'ForeignData')) return 'image';

  const candidates = [masterName, shapeNode.attrs.NameU, shapeNode.attrs.Name];
  for (const raw of candidates) {
    if (!raw) continue;
    const normalized = raw.replace(/\.\d+$/, '').trim().toLowerCase();
    if (!normalized) continue;
    for (const [pattern, kind] of NAME_KINDS) {
      if (pattern.test(normalized)) return kind;
    }
  }

  if (shapeType === 'Group') return 'container';
  if (text && cells.get('FillPattern') === '0' && cells.get('LinePattern') === '0') {
    return 'text';
  }
  return 'unknown';
}

function relType(type: string, name: string): boolean {
  return type.endsWith(`/relationships/${name}`);
}

function resolveLimits(overrides?: Partial<VsdxLimits>): VsdxLimits {
  const out = { ...DEFAULT_VSDX_LIMITS };
  if (!overrides) return out;
  return {
    maxPages: overrides.maxPages ?? out.maxPages,
    maxShapesPerPage: overrides.maxShapesPerPage ?? out.maxShapesPerPage,
    maxDepth: overrides.maxDepth ?? out.maxDepth,
    maxTextLength: overrides.maxTextLength ?? out.maxTextLength,
    maxXmlBytes: overrides.maxXmlBytes ?? out.maxXmlBytes,
    maxZipParts: overrides.maxZipParts ?? out.maxZipParts,
    maxZipPartBytes: overrides.maxZipPartBytes ?? out.maxZipPartBytes,
    maxZipTotalBytes: overrides.maxZipTotalBytes ?? out.maxZipTotalBytes,
  };
}

function readGlue(contents: XmlNode): Map<string, { begin?: string; end?: string }> {
  const glue = new Map<string, { begin?: string; end?: string }>();
  for (const conn of childrenNamed(child(contents, 'Connects'), 'Connect')) {
    const from = conn.attrs.FromSheet;
    const to = conn.attrs.ToSheet;
    const cell = conn.attrs.FromCell ?? '';
    const part = conn.attrs.FromPart ?? '';
    if (!from || !to) continue;
    const ends = glue.get(from) ?? {};
    if (cell.startsWith('Begin') || part === '9') ends.begin = to;
    else if (cell.startsWith('End') || part === '12') ends.end = to;
    glue.set(from, ends);
  }
  return glue;
}

export function readVsdx(
  bytes: Uint8Array,
  options: ReadVsdxOptions = {},
): VisioDocument {
  const limits = resolveLimits(options.limits);
  const inflate =
    options.inflateRaw ??
    ((compressed: Uint8Array, maxOutputLength: number) =>
      inflateRawSync(compressed, { maxOutputLength }));

  const zip = BoundedZip.open(bytes, limits, inflate);
  const rootRels = zip.readRels('');
  const documentRel = rootRels.find(
    (rel) => rel.type.includes('schemas.microsoft.com/visio/') && relType(rel.type, 'document'),
  );
  if (!documentRel) {
    throw new VsdxError('not-vsdx', 'Archive is a zip file but not a Visio .vsdx drawing');
  }

  const documentXml = zip.readXml(documentRel.target);
  if (!documentXml) {
    throw new VsdxError('missing-part', `Missing VSDX document part "${documentRel.target}"`);
  }

  const docRels = zip.readRels(documentRel.target);
  const pagesRel = docRels.find((rel) => relType(rel.type, 'pages'));
  const pagesXml = pagesRel ? zip.readXml(pagesRel.target) : null;
  if (!pagesRel || !pagesXml) {
    throw new VsdxError('missing-part', 'The drawing has no pages part');
  }

  const losses: ImportLoss[] = [];
  const masterNames = new Map<string, string>();
  const mastersRel = docRels.find((rel) => relType(rel.type, 'masters'));
  if (mastersRel) {
    try {
      const mastersXml = zip.readXml(mastersRel.target);
      for (const master of childrenNamed(mastersXml ?? undefined, 'Master')) {
        if (master.attrs.ID !== undefined) {
          masterNames.set(master.attrs.ID, master.attrs.NameU ?? master.attrs.Name ?? '');
        }
      }
    } catch {
      losses.push({
        code: 'master-unreadable',
        page: '*',
        pageId: '*',
        message: 'Masters list could not be read; shapes fall back to local names and losses',
      });
    }
  }

  const pageRels = zip.readRels(pagesRel.target);
  const listedPages = childrenNamed(pagesXml, 'Page');
  if (listedPages.length > limits.maxPages) {
    losses.push({
      code: 'pages-truncated',
      page: '*',
      pageId: '*',
      message: `Only the first ${limits.maxPages} of ${listedPages.length} pages were read`,
    });
  }

  const pages: VisioPage[] = [];
  for (const [pageIdx, pageEl] of listedPages.slice(0, limits.maxPages).entries()) {
    const pageId = pageEl.attrs.ID ?? String(pageIdx + 1);
    const pageName = pageEl.attrs.Name ?? pageEl.attrs.NameU ?? `Page-${pageIdx + 1}`;
    const relId = child(pageEl, 'Rel')?.attrs.id;
    const part = pageRels.find((rel) => rel.id === relId)?.target;
    let contents: XmlNode | null = null;
    try {
      contents = part ? zip.readXml(part) : null;
    } catch {
      contents = null;
    }
    if (!part || !contents) {
      losses.push({
        code: 'page-unreadable',
        page: pageName,
        pageId,
        message: `Page "${pageName}" could not be read`,
      });
      continue;
    }

    const pageSheet = cellsOf(child(pageEl, 'PageSheet'));
    const rawPageScale = num(pageSheet.get('PageScale'), 1);
    const rawDrawingScale = num(pageSheet.get('DrawingScale'), 1);
    const ratio = (rawPageScale > 0 ? rawPageScale : 1) / (rawDrawingScale > 0 ? rawDrawingScale : 1);
    const scale = PX_PER_INCH * Math.max(1e-4, Math.min(1e4, ratio));
    const heightIn = num(pageSheet.get('PageHeight'), 11);
    const widthIn = num(pageSheet.get('PageWidth'), 8.5);
    const safeHeightIn = heightIn > 0 ? heightIn : 11;
    const safeWidthIn = widthIn > 0 ? widthIn : 8.5;

    const glue = readGlue(contents);
    const seenIds = new Set<string>();
    const shapes: VisioShapeSummary[] = [];
    const connectors: VisioConnectorSummary[] = [];
    let count = 0;

    const walkShapes = (
      parentEl: XmlNode | undefined,
      offsetX: number,
      offsetY: number,
      parentId: string | null,
      depth: number,
    ): void => {
      for (const shapeEl of childrenNamed(parentEl, 'Shape')) {
        if (shapeEl.attrs.Type === 'Guide') continue;
        if (count >= limits.maxShapesPerPage) {
          losses.push({
            code: 'shapes-truncated',
            page: pageName,
            pageId,
            message: `Only the first ${limits.maxShapesPerPage} shapes on page "${pageName}" were read`,
          });
          return;
        }
        count++;

        const rawId = shapeEl.attrs.ID ?? `shape-${count}`;
        let shapeId = rawId;
        if (seenIds.has(shapeId)) {
          let n = 2;
          while (seenIds.has(`${rawId}~${n}`)) n++;
          shapeId = `${rawId}~${n}`;
          losses.push({
            code: 'duplicate-shape-id',
            page: pageName,
            pageId,
            shapeId: rawId,
            message: `Duplicate shape id "${rawId}" on page "${pageName}" renamed to "${shapeId}"`,
          });
        }
        seenIds.add(shapeId);

        const cells = cellsOf(shapeEl);
        const masterName =
          shapeEl.attrs.Master !== undefined ? (masterNames.get(shapeEl.attrs.Master) ?? null) : null;
        const shapeName = shapeEl.attrs.NameU ?? shapeEl.attrs.Name ?? '';
        let text = textOfNode(child(shapeEl, 'Text'));
        if (text.length > limits.maxTextLength) {
          text = text.slice(0, limits.maxTextLength);
          losses.push({
            code: 'text-truncated',
            page: pageName,
            pageId,
            shapeId,
            shapeName,
            message: `Text on shape "${shapeId}" truncated to ${limits.maxTextLength} characters`,
          });
        }

        const isConnector = cells.has('BeginX') && cells.has('EndX');
        if (isConnector) {
          const beginX = round3((offsetX + num(cells.get('BeginX'), 0)) * scale);
          const beginY = round3((safeHeightIn - (offsetY + num(cells.get('BeginY'), 0))) * scale);
          const endX = round3((offsetX + num(cells.get('EndX'), 0)) * scale);
          const endY = round3((safeHeightIn - (offsetY + num(cells.get('EndY'), 0))) * scale);
          const glued = glue.get(rawId);
          connectors.push({
            id: shapeId,
            name: shapeName,
            begin: { x: beginX, y: beginY },
            end: { x: endX, y: endY },
            beginShapeId: glued?.begin ?? null,
            endShapeId: glued?.end ?? null,
            text,
            layerIndex: count,
          });
        } else {
          const wIn = Math.abs(num(cells.get('Width'), 1));
          const hIn = Math.abs(num(cells.get('Height'), 1));
          const pinX = offsetX + num(cells.get('PinX'), wIn / 2);
          const pinY = offsetY + num(cells.get('PinY'), hIn / 2);
          const angleRad = num(cells.get('Angle'), 0);
          const rotation = round3((((-angleRad * 180) / Math.PI) % 360 + 360) % 360);
          const x = round3((pinX - wIn / 2) * scale);
          const y = round3((safeHeightIn - (pinY + hIn / 2)) * scale);
          const width = round3(wIn * scale);
          const height = round3(hIn * scale);
          const kind = classifyShapeKind(shapeEl, masterName, cells, text);

          if (kind === 'unknown') {
            losses.push({
              code: 'unknown-shape',
              page: pageName,
              pageId,
              shapeId,
              shapeName,
              masterName,
              message: `Unknown shape "${shapeName || shapeId}" on page "${pageName}" imported as safe placeholder`,
            });
          } else if (kind === 'image') {
            losses.push({
              code: 'unsupported-foreign-data',
              page: pageName,
              pageId,
              shapeId,
              shapeName,
              masterName,
              message: `Foreign/image shape "${shapeName || shapeId}" on page "${pageName}" imported without embedded payload`,
            });
          }

          shapes.push({
            id: shapeId,
            name: shapeName,
            masterName,
            kind,
            x,
            y,
            width,
            height,
            rotation,
            text,
            layerIndex: count,
            parentId,
          });

          const nested = child(shapeEl, 'Shapes');
          if (nested) {
            if (depth >= limits.maxDepth) {
              losses.push({
                code: 'depth-truncated',
                page: pageName,
                pageId,
                shapeId,
                message: `Nested group on page "${pageName}" exceeded depth limit ${limits.maxDepth}`,
              });
            } else {
              const locPinX = num(cells.get('LocPinX'), wIn / 2);
              const locPinY = num(cells.get('LocPinY'), hIn / 2);
              walkShapes(nested, pinX - locPinX, pinY - locPinY, shapeId, depth + 1);
            }
          }
        }
      }
    };

    walkShapes(child(contents, 'Shapes'), 0, 0, null, 0);
    pages.push({
      id: pageId,
      name: pageName,
      width: round3(safeWidthIn * scale),
      height: round3(safeHeightIn * scale),
      shapes,
      connectors,
    });
  }

  return { pages, losses };
}

export function importVsdxToBoard(
  bytes: Uint8Array,
  options: ImportVsdxOptions = {},
): ImportVsdxResult {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const document = readVsdx(bytes, options);
  const idFactory = options.idFactory ?? createOpaqueId;

  const losses: ImportLoss[] = [...document.losses];
  const sourceIdMap = new Map<string, BoardId>();
  const nodes: BoardNode[] = [];
  const edges: BoardEdge[] = [];

  let pageOffsetY = 0;
  for (const page of document.pages) {
    const pageKey = (shapeId: string): string => `${page.id}:${shapeId}`;

    for (const shape of page.shapes) {
      const nodeId = idFactory('vsdx_node');
      sourceIdMap.set(pageKey(shape.id), nodeId);
      nodes.push({
        id: nodeId,
        kind: shape.kind,
        geometry: {
          x: shape.x,
          y: round3(shape.y + pageOffsetY),
          width: shape.width,
          height: shape.height,
          rotation: shape.rotation,
        },
        text: shape.text,
        locked: false,
        layerIndex: nodes.length,
        groupId: null,
        meta: {
          vsdxPageId: page.id,
          vsdxPageName: page.name,
          vsdxShapeId: shape.id,
          vsdxShapeName: shape.name,
          vsdxMasterName: shape.masterName,
          lossPlaceholder: shape.kind === 'unknown' || shape.kind === 'image',
        },
      });
    }

    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    for (const conn of page.connectors) {
      const fromId = conn.beginShapeId ? sourceIdMap.get(pageKey(conn.beginShapeId)) : undefined;
      const toId = conn.endShapeId ? sourceIdMap.get(pageKey(conn.endShapeId)) : undefined;
      if (!fromId || !toId || fromId === toId) {
        losses.push({
          code: 'dangling-connector',
          page: page.name,
          pageId: page.id,
          shapeId: conn.id,
          shapeName: conn.name,
          message: `Connector "${conn.id}" on page "${page.name}" has unresolved or self-looping endpoints`,
        });
        continue;
      }
      const edgeId = idFactory('vsdx_edge');
      sourceIdMap.set(pageKey(conn.id), edgeId);
      const draft: BoardEdge = {
        id: edgeId,
        from: fromId,
        to: toId,
        routing: 'straight',
        ...(conn.text ? { label: conn.text } : {}),
        locked: false,
        layerIndex: edges.length,
        points: [
          { x: conn.begin.x, y: round3(conn.begin.y + pageOffsetY) },
          { x: conn.end.x, y: round3(conn.end.y + pageOffsetY) },
        ],
      };
      edges.push(recomputeEdgePoints(nodesById, draft));
    }

    pageOffsetY += page.height + 64;
  }

  const board = createBoard({
    id: options.boardId !== undefined ? assertOpaqueId(options.boardId, 'boardId') : idFactory('brd'),
    version: 0,
    nodes,
    edges,
    groups: [],
    source: {
      kind: 'vsdx-import',
      originalByteLength: bytes.byteLength,
      originalSha256: sha256,
      pageCount: document.pages.length,
      readOnlyOriginal: true,
    },
  });
  validateGraph(board);

  return {
    document,
    board,
    losses,
    sourceIdMap,
    source: {
      byteLength: bytes.byteLength,
      sha256,
      readOnly: true,
      mutatesOriginal: false,
    },
  };
}
