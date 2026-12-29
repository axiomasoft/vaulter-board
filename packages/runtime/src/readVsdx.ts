import { Inflate } from 'fflate';
import {
  assertOpaqueId,
  createBoard,
  createOpaqueId,
  recomputeEdgePoints,
  type Board,
  type BoardEdge,
  type BoardGroup,
  type BoardId,
  type BoardNode,
  type BoardNodeKind,
  type Point,
} from './graph.ts';
import { crc32, sha256Hex } from './sha256.ts';

const PX_PER_INCH = 96;
const MAX_MAGNITUDE = 1e5;
const FORBIDDEN_ATTR_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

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
  readonly maxTotalShapes: number;
  readonly maxDepth: number;
  readonly maxTextLength: number;
  readonly maxXmlBytes: number;
  readonly maxXmlElements: number;
  readonly maxZipParts: number;
  readonly maxZipPartBytes: number;
  readonly maxZipTotalBytes: number;
}

export const DEFAULT_VSDX_LIMITS: VsdxLimits = {
  maxPages: 200,
  maxShapesPerPage: 5000,
  maxTotalShapes: 20000,
  maxDepth: 32,
  maxTextLength: 20000,
  maxXmlBytes: 32 * 1024 * 1024,
  maxXmlElements: 250000,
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
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function emptyDict(): Record<string, string> {
  return Object.create(null) as Record<string, string>;
}

/**
 * Streaming bounded raw DEFLATE inflation using fflate.Inflate.
 * Aborts immediately before allocating past maxOutputLength to neutralize zip bombs.
 */
function boundedInflateRaw(compressed: Uint8Array, maxOutputLength: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let overflow = false;
  let streamError: unknown = null;

  const inflater = new Inflate((chunk) => {
    if (overflow) return;
    total += chunk.length;
    if (total > maxOutputLength) {
      overflow = true;
      return;
    }
    chunks.push(chunk);
  });

  const CHUNK_SIZE = 16 * 1024;
  try {
    for (let offset = 0; offset < compressed.length; offset += CHUNK_SIZE) {
      const end = Math.min(offset + CHUNK_SIZE, compressed.length);
      const isFinal = end === compressed.length;
      inflater.push(compressed.subarray(offset, end), isFinal);
      if (overflow) {
        throw new VsdxError('zip-limit', `Inflated entry exceeds limit ${maxOutputLength}`);
      }
    }
    if (compressed.length === 0) {
      inflater.push(new Uint8Array(0), true);
    }
  } catch (err) {
    streamError = err;
  }

  if (overflow) {
    throw new VsdxError('zip-limit', `Inflated entry exceeds limit ${maxOutputLength}`);
  }
  if (streamError !== null) {
    if (streamError instanceof VsdxError) throw streamError;
    throw new VsdxError('invalid-zip', 'Corrupt compressed stream in zip archive');
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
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
        const commentLen = readUint16LE(bytes, i + 20);
        if (i + 22 + commentLen === bytes.length) {
          eocd = i;
          break;
        }
      }
    }
    if (eocd < 0) {
      throw new VsdxError('invalid-zip', 'Valid zip end-of-central-directory record not found');
    }

    const totalEntries = readUint16LE(bytes, eocd + 10);
    const cdSize = readUint32LE(bytes, eocd + 12);
    const cdOffset = readUint32LE(bytes, eocd + 16);

    if (totalEntries > limits.maxZipParts) {
      throw new VsdxError('zip-limit', `Zip entry count ${totalEntries} exceeds limit ${limits.maxZipParts}`);
    }
    const cdEnd = cdOffset + cdSize;
    if (cdEnd > eocd || cdEnd > bytes.length) {
      throw new VsdxError('invalid-zip', 'Central directory extends past EOCD or end of file');
    }

    const entries = new Map<string, ZipEntry>();
    const seenLower = new Set<string>();
    let pos = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
      if (pos + 46 > cdEnd || readUint32LE(bytes, pos) !== 0x02014b50) {
        throw new VsdxError('invalid-zip', 'Invalid central directory header');
      }
      const method = readUint16LE(bytes, pos + 10);
      const entryCrc = readUint32LE(bytes, pos + 16);
      const compressedSize = readUint32LE(bytes, pos + 20);
      const uncompressedSize = readUint32LE(bytes, pos + 24);
      const nameLen = readUint16LE(bytes, pos + 28);
      const extraLen = readUint16LE(bytes, pos + 30);
      const commentLen = readUint16LE(bytes, pos + 32);
      const localHeaderOffset = readUint32LE(bytes, pos + 42);
      const nextPos = pos + 46 + nameLen + extraLen + commentLen;
      if (nextPos > cdEnd) {
        throw new VsdxError('invalid-zip', 'Central directory entry extends past directory bounds');
      }
      const rawName = textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      if (!rawName.endsWith('/')) {
        const name = normalizeZipPath(rawName);
        const lower = name.toLowerCase();
        if (seenLower.has(lower)) {
          throw new VsdxError('invalid-zip', `Duplicate zip entry "${name}"`);
        }
        seenLower.add(lower);
        if (compressedSize > limits.maxZipPartBytes) {
          throw new VsdxError(
            'zip-limit',
            `Entry "${name}" compressed size ${compressedSize} exceeds limit ${limits.maxZipPartBytes}`,
          );
        }
        if (uncompressedSize > limits.maxZipPartBytes) {
          throw new VsdxError(
            'zip-limit',
            `Entry "${name}" uncompressed size ${uncompressedSize} exceeds limit ${limits.maxZipPartBytes}`,
          );
        }
        entries.set(name, {
          name,
          method,
          crc32: entryCrc,
          compressedSize,
          uncompressedSize,
          localHeaderOffset,
        });
      }
      pos = nextPos;
    }

    return new BoundedZip(bytes, entries, limits, inflateRaw);
  }

  readBytes(part: string): Uint8Array | null {
    const key = normalizeZipPath(part);
    const entry = this.entries.get(key);
    if (!entry) return null;

    if (entry.compressedSize > this.limits.maxZipPartBytes || entry.uncompressedSize > this.limits.maxZipPartBytes) {
      throw new VsdxError('zip-limit', `Entry "${key}" exceeds maxZipPartBytes`);
    }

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

    const remainingTotal = this.limits.maxZipTotalBytes - this.extractedTotal;
    const effectiveLimit = Math.min(this.limits.maxZipPartBytes, remainingTotal);
    if (effectiveLimit < 0 || entry.uncompressedSize > effectiveLimit) {
      throw new VsdxError('zip-limit', `Extracting "${key}" would exceed zip extraction limits`);
    }

    const compressed = this.bytes.subarray(dataStart, dataEnd);
    let out: Uint8Array;
    if (entry.method === 0) {
      if (compressed.length > effectiveLimit) {
        throw new VsdxError('zip-limit', `Stored entry "${key}" exceeds zip size limits`);
      }
      out = compressed.slice();
    } else if (entry.method === 8) {
      try {
        out = this.inflateRaw(compressed, effectiveLimit);
      } catch (err) {
        if (err instanceof VsdxError) throw err;
        throw new VsdxError('zip-limit', `Failed to inflate "${key}" within size limit ${effectiveLimit}`);
      }
    } else {
      throw new VsdxError('unsupported-compression', `Unsupported zip compression method ${entry.method} in "${key}"`);
    }

    if (out.length > this.limits.maxZipPartBytes) {
      throw new VsdxError('zip-limit', `Inflated entry "${key}" exceeds maxZipPartBytes`);
    }
    if (out.length !== entry.uncompressedSize) {
      throw new VsdxError('invalid-zip', `Size mismatch for entry "${key}"`);
    }
    if (crc32(out) !== entry.crc32) {
      throw new VsdxError('invalid-zip', `CRC-32 mismatch for entry "${key}"`);
    }

    this.extractedTotal += out.length;
    if (this.extractedTotal > this.limits.maxZipTotalBytes) {
      throw new VsdxError('zip-limit', 'Extracted archive size exceeds maxZipTotalBytes');
    }
    return out;
  }

  readXml(part: string): XmlNode | null {
    const raw = this.readBytes(part);
    if (!raw) return null;
    if (raw.length > this.limits.maxXmlBytes) {
      throw new VsdxError('zip-limit', `XML part "${part}" exceeds maxXmlBytes ${this.limits.maxXmlBytes}`);
    }
    return parseXml(textDecoder.decode(raw), 128, this.limits.maxXmlElements);
  }

  readRels(part: string): { id: string; type: string; target: string }[] {
    const relsPath =
      part === ''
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

function isLegalXmlCodePoint(code: number): boolean {
  if (!Number.isInteger(code)) return false;
  if (code === 0x09 || code === 0x0a || code === 0x0d) return true;
  if (code >= 0x20 && code <= 0xd7ff) return true;
  if (code >= 0xe000 && code <= 0xfffd) return true;
  if (code >= 0x10000 && code <= 0x10ffff) return true;
  return false;
}

function stripIllegalXmlChars(input: string): string {
  // Strip C0 control chars except TAB/LF/CR and strip lone surrogates / non-characters.
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i++;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    if (isLegalXmlCodePoint(code)) {
      out += input[i];
    }
  }
  return out;
}

function decodeXmlEntities(input: string): string {
  const decoded = !input.includes('&')
    ? input
    : input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_match, ent: string) => {
        switch (ent) {
          case 'amp':
            return '&';
          case 'lt':
            return '<';
          case 'gt':
            return '>';
          case 'quot':
            return '"';
          case 'apos':
            return "'";
          default: {
            const code = ent.startsWith('#x')
              ? Number.parseInt(ent.slice(2), 16)
              : Number.parseInt(ent.slice(1), 10);
            return isLegalXmlCodePoint(code) ? String.fromCodePoint(code) : '';
          }
        }
      });
  return stripIllegalXmlChars(decoded);
}

function localName(tag: string): string {
  const colon = tag.indexOf(':');
  return colon >= 0 ? tag.slice(colon + 1) : tag;
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs = emptyDict();
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    const key = localName(match[1]);
    if (FORBIDDEN_ATTR_KEYS.has(key)) continue;
    attrs[key] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

/**
 * Quote-aware tag closing bracket scanner so '>' inside quoted attributes does not truncate tags.
 */
function findTagEnd(xml: string, start: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = start; i < xml.length; i++) {
    const ch = xml[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function parseXml(xml: string, maxDepth = 128, maxElements = DEFAULT_VSDX_LIMITS.maxXmlElements): XmlNode {
  const root: XmlNode = { name: '#root', attrs: emptyDict(), children: [] };
  const stack: XmlNode[] = [root];
  let pos = 0;
  let elementCount = 0;

  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      const tail = xml.slice(pos);
      if (tail) {
        stack[stack.length - 1].children.push({
          name: TEXT_NODE,
          attrs: emptyDict(),
          children: [],
          text: decodeXmlEntities(tail),
        });
      }
      break;
    }
    if (lt > pos) {
      const text = xml.slice(pos, lt);
      if (text) {
        stack[stack.length - 1].children.push({
          name: TEXT_NODE,
          attrs: emptyDict(),
          children: [],
          text: decodeXmlEntities(text),
        });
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
      stack[stack.length - 1].children.push({
        name: TEXT_NODE,
        attrs: emptyDict(),
        children: [],
        text: stripIllegalXmlChars(xml.slice(lt + 9, end)),
      });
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
      throw new VsdxError('invalid-xml', 'DTD and entity declarations are not permitted');
    }

    const gt = findTagEnd(xml, lt + 1);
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

    elementCount++;
    if (elementCount > maxElements) {
      throw new VsdxError('zip-limit', `XML element count exceeds limit ${maxElements}`);
    }

    const selfClosing = inner.endsWith('/');
    const content = selfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = content.search(/\s/);
    const rawTag = spaceIdx >= 0 ? content.slice(0, spaceIdx) : content;
    const attrStr = spaceIdx >= 0 ? content.slice(spaceIdx + 1) : '';
    const node: XmlNode = {
      name: localName(rawTag),
      attrs: attrStr ? parseAttributes(attrStr) : emptyDict(),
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
  [/frame/, 'frame'],
  [/container/, 'container'],
  [/sticky|note/, 'note'],
  [/comment|callout/, 'comment'],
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
    maxTotalShapes: overrides.maxTotalShapes ?? out.maxTotalShapes,
    maxDepth: overrides.maxDepth ?? out.maxDepth,
    maxTextLength: overrides.maxTextLength ?? out.maxTextLength,
    maxXmlBytes: overrides.maxXmlBytes ?? out.maxXmlBytes,
    maxXmlElements: overrides.maxXmlElements ?? out.maxXmlElements,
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
  const inflate = options.inflateRaw ?? boundedInflateRaw;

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
  let totalShapesAcrossPages = 0;

  for (const [pageIdx, pageEl] of listedPages.slice(0, limits.maxPages).entries()) {
    const pageId = pageEl.attrs.ID ?? String(pageIdx + 1);
    const pageName = pageEl.attrs.Name ?? pageEl.attrs.NameU ?? `Page-${pageIdx + 1}`;
    const relId = child(pageEl, 'Rel')?.attrs.id;
    const part = pageRels.find((rel) => rel.id === relId)?.target;
    let contents: XmlNode | null = null;
    try {
      contents = part ? zip.readXml(part) : null;
    } catch (err) {
      if (err instanceof VsdxError && err.code === 'zip-limit') {
        throw err;
      }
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
    let pageTruncated = false;

    const walkShapes = (
      parentEl: XmlNode | undefined,
      offsetX: number,
      offsetY: number,
      parentId: string | null,
      depth: number,
    ): void => {
      for (const shapeEl of childrenNamed(parentEl, 'Shape')) {
        if (shapeEl.attrs.Type === 'Guide') continue;
        if (count >= limits.maxShapesPerPage || totalShapesAcrossPages >= limits.maxTotalShapes) {
          if (!pageTruncated) {
            pageTruncated = true;
            losses.push({
              code: 'shapes-truncated',
              page: pageName,
              pageId,
              message:
                totalShapesAcrossPages >= limits.maxTotalShapes
                  ? `Total shape limit (${limits.maxTotalShapes}) reached while reading page "${pageName}"`
                  : `Only the first ${limits.maxShapesPerPage} shapes on page "${pageName}" were read`,
            });
          }
          return;
        }
        count++;
        totalShapesAcrossPages++;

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
  const sha256 = sha256Hex(bytes);
  const document = readVsdx(bytes, options);
  const idFactory = options.idFactory ?? createOpaqueId;

  const losses: ImportLoss[] = [...document.losses];
  const sourceIdMap = new Map<string, BoardId>();
  const nodes: BoardNode[] = [];
  const edges: BoardEdge[] = [];
  const groups: BoardGroup[] = [];

  let pageOffsetY = 0;
  for (const page of document.pages) {
    const pageKey = (shapeId: string): string => `${page.id}:${shapeId}`;

    // Identify parent shapes that have nested children so we can preserve grouping hierarchy.
    const childrenByParentShapeId = new Map<string, VisioShapeSummary[]>();
    const shapeById = new Map<string, VisioShapeSummary>();
    for (const shape of page.shapes) {
      shapeById.set(shape.id, shape);
      if (shape.parentId !== null) {
        let list = childrenByParentShapeId.get(shape.parentId);
        if (!list) {
          list = [];
          childrenByParentShapeId.set(shape.parentId, list);
        }
        list.push(shape);
      }
    }

    // Create a BoardGroup for every parent shape that owns children on this page.
    const groupIdByParentShapeId = new Map<string, BoardId>();
    for (const parentShapeId of childrenByParentShapeId.keys()) {
      groupIdByParentShapeId.set(parentShapeId, idFactory('vsdx_grp'));
    }

    // Track memberIds per group so bidirectional invariants hold identically.
    const groupMembers = new Map<BoardId, BoardId[]>();
    for (const gid of groupIdByParentShapeId.values()) {
      groupMembers.set(gid, []);
    }

    for (const shape of page.shapes) {
      const nodeId = idFactory('vsdx_node');
      sourceIdMap.set(pageKey(shape.id), nodeId);

      // Assign groupId if this shape has a parent group, OR if it is the container of a group itself
      // (a container shape with no parent becomes a member of its own group unless it has an enclosing parent).
      let assignedGroupId: BoardId | null = null;
      if (shape.parentId !== null && groupIdByParentShapeId.has(shape.parentId)) {
        assignedGroupId = groupIdByParentShapeId.get(shape.parentId) ?? null;
      } else if (groupIdByParentShapeId.has(shape.id)) {
        assignedGroupId = groupIdByParentShapeId.get(shape.id) ?? null;
      }

      if (assignedGroupId !== null) {
        groupMembers.get(assignedGroupId)?.push(nodeId);
      }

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
        groupId: assignedGroupId,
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

    // Wire nested BoardGroup hierarchy when a parent shape itself has a parent shape with a group.
    for (const [parentShapeId, gid] of groupIdByParentShapeId.entries()) {
      const parentShape = shapeById.get(parentShapeId);
      let enclosingGroupId: BoardId | null = null;
      if (parentShape && parentShape.parentId !== null) {
        enclosingGroupId = groupIdByParentShapeId.get(parentShape.parentId) ?? null;
        if (enclosingGroupId === gid) {
          enclosingGroupId = null;
        }
        if (enclosingGroupId !== null) {
          groupMembers.get(enclosingGroupId)?.push(gid);
        }
      }
      groups.push({
        id: gid,
        memberIds: groupMembers.get(gid) ?? [],
        parentGroupId: enclosingGroupId,
        locked: false,
        layerIndex: groups.length,
        ...(parentShape?.text || parentShape?.name
          ? { name: parentShape.text || parentShape.name }
          : {}),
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
    groups,
    source: {
      kind: 'vsdx-import',
      originalByteLength: bytes.byteLength,
      originalSha256: sha256,
      pageCount: document.pages.length,
      readOnlyOriginal: true,
    },
  });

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
