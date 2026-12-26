import type {
  Board,
  BoardOutline,
  CommandBatch,
  ImportLoss,
  MermaidDirection,
} from '@vaulter/board-runtime';

export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly retryable?: boolean;
  readonly request_id?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export class BoardApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly requestId?: string;
  readonly problem: ProblemDetails;

  constructor(problem: ProblemDetails) {
    super(problem.detail || problem.title || problem.code);
    this.name = 'BoardApiError';
    this.status = problem.status;
    this.code = problem.code;
    this.retryable = Boolean(problem.retryable);
    this.requestId = problem.request_id;
    this.problem = problem;
  }
}

export interface BoardClientOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly headers?: () => Record<string, string> | Promise<Record<string, string>>;
}

export type BoardTemplate = 'blank' | 'flowchart' | 'kanban' | 'architecture' | 'retrospective';

export interface BoardSnapshotEnvelope {
  readonly nodeId: string;
  readonly documentId: string;
  readonly etag: string;
  readonly generation: number;
  readonly position: number;
  readonly editable: boolean;
  readonly board: Board;
}

export interface BoardBatchResponse {
  readonly status: 'committed' | 'replayed';
  readonly batchId: string;
  readonly receiptId: string;
  readonly etag: string;
  readonly generation: number;
  readonly position: number;
  readonly board: Board;
}

export interface BoardImportResponse {
  readonly created: boolean;
  readonly nodeId: string;
  readonly documentId: string;
  readonly etag: string;
  readonly sourceSha256: string;
  readonly sourceBlobId: string;
  readonly losses: readonly ImportLoss[];
  readonly board: Board;
}

export interface BoardExportResponse {
  readonly format: 'svg' | 'json' | 'mermaid';
  readonly mimeType: string;
  readonly content: string;
}

export interface BoardComment {
  readonly id: string;
  readonly documentId: string;
  readonly targetType: 'node' | 'edge' | 'group' | 'region';
  readonly targetId: string | null;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly authorType: string;
  readonly authorId: string;
  readonly body: string;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BoardClient {
  createBoard(
    driveId: string,
    input: { readonly name: string; readonly parentId?: string | null; readonly template?: BoardTemplate },
  ): Promise<BoardSnapshotEnvelope>;
  getBoard(nodeId: string): Promise<BoardSnapshotEnvelope>;
  applyBatch(nodeId: string, batch: CommandBatch, etag: string): Promise<BoardBatchResponse>;
  getOutline(nodeId: string): Promise<BoardOutline>;
  importVsdx(
    driveId: string,
    input: {
      readonly name: string;
      readonly contentB64: string;
      readonly parentId?: string | null;
      readonly requestKey?: string;
    },
  ): Promise<BoardImportResponse>;
  exportBoard(
    nodeId: string,
    input: { readonly format: 'svg' | 'json' | 'mermaid'; readonly direction?: MermaidDirection },
  ): Promise<BoardExportResponse>;
  listComments(nodeId: string): Promise<readonly BoardComment[]>;
  createComment(
    nodeId: string,
    input: {
      readonly targetType: 'node' | 'edge' | 'group' | 'region';
      readonly targetId?: string | null;
      readonly anchorX?: number;
      readonly anchorY?: number;
      readonly body: string;
    },
  ): Promise<BoardComment>;
  updateComment(
    nodeId: string,
    commentId: string,
    input: { readonly body?: string; readonly resolved?: boolean },
  ): Promise<BoardComment>;
}

async function parseErrorResponse(response: Response): Promise<BoardApiError> {
  const fallback: ProblemDetails = {
    type: 'about:blank',
    title: response.statusText || 'Request failed',
    status: response.status,
    code: `http_${response.status}`,
    detail: response.statusText || `HTTP ${response.status}`,
    retryable: response.status >= 500 || response.status === 429,
  };
  try {
    const body = (await response.json()) as Partial<ProblemDetails>;
    return new BoardApiError({
      type: typeof body.type === 'string' ? body.type : fallback.type,
      title: typeof body.title === 'string' ? body.title : fallback.title,
      status: typeof body.status === 'number' ? body.status : response.status,
      code: typeof body.code === 'string' ? body.code : fallback.code,
      detail: typeof body.detail === 'string' ? body.detail : fallback.detail,
      retryable: typeof body.retryable === 'boolean' ? body.retryable : fallback.retryable,
      request_id: typeof body.request_id === 'string' ? body.request_id : undefined,
      meta: body.meta && typeof body.meta === 'object' ? body.meta : undefined,
    });
  } catch {
    return new BoardApiError(fallback);
  }
}

export function createBoardClient(options: BoardClientOptions = {}): BoardClient {
  const baseUrl = (options.baseUrl ?? '/api/vaulter-board/v1').replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  async function requestJson<T>(
    path: string,
    init: RequestInit & { readonly extraHeaders?: Record<string, string> } = {},
  ): Promise<{ readonly data: T; readonly etag: string }> {
    const dynamicHeaders = options.headers ? await options.headers() : {};
    const headers: Record<string, string> = {
      Accept: 'application/json, application/problem+json',
      ...dynamicHeaders,
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(init.extraHeaders ?? {}),
    };

    const response = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    const payload = (await response.json()) as { readonly data: T };
    return {
      data: payload.data,
      etag: response.headers.get('ETag') ?? '',
    };
  }

  return {
    async createBoard(driveId, input) {
      const { data, etag } = await requestJson<Record<string, unknown>>(
        `/drives/${encodeURIComponent(driveId)}/boards`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: input.name,
            parent_id: input.parentId ?? null,
            template: input.template ?? 'blank',
          }),
        },
      );
      return {
        nodeId: String(data.node_id),
        documentId: String(data.document_id),
        etag: etag || String(data.etag ?? ''),
        generation: Number(data.generation ?? 0),
        position: Number(data.position ?? 0),
        editable: Boolean(data.editable ?? true),
        board: data.board as Board,
      };
    },

    async getBoard(nodeId) {
      const { data, etag } = await requestJson<Record<string, unknown>>(
        `/boards/${encodeURIComponent(nodeId)}`,
        { method: 'GET' },
      );
      return {
        nodeId: String(data.node_id ?? nodeId),
        documentId: String(data.document_id),
        etag: etag || String(data.etag ?? ''),
        generation: Number(data.generation ?? 0),
        position: Number(data.position ?? 0),
        editable: Boolean(data.editable ?? false),
        board: data.board as Board,
      };
    },

    async applyBatch(nodeId, batch, etag) {
      const { data, etag: nextEtag } = await requestJson<Record<string, unknown>>(
        `/boards/${encodeURIComponent(nodeId)}/batches`,
        {
          method: 'POST',
          extraHeaders: {
            'If-Match': etag,
            'X-Vaulter-If-Match': etag,
            'Idempotency-Key': batch.batchId,
          },
          body: JSON.stringify({
            batch_id: batch.batchId,
            expected_version: batch.expectedVersion,
            ops: batch.ops,
          }),
        },
      );
      return {
        status: (data.status === 'replayed' ? 'replayed' : 'committed') as 'committed' | 'replayed',
        batchId: String(data.batch_id ?? batch.batchId),
        receiptId: String(data.receipt_id ?? ''),
        etag: nextEtag || String(data.etag ?? ''),
        generation: Number(data.generation ?? 0),
        position: Number(data.position ?? 0),
        board: data.board as Board,
      };
    },

    async getOutline(nodeId) {
      const { data } = await requestJson<BoardOutline>(
        `/boards/${encodeURIComponent(nodeId)}/outline`,
        { method: 'GET' },
      );
      return data;
    },

    async importVsdx(driveId, input) {
      const requestKey = input.requestKey ?? globalThis.crypto.randomUUID();
      const { data, etag } = await requestJson<Record<string, unknown>>(
        `/drives/${encodeURIComponent(driveId)}/boards/import-vsdx`,
        {
          method: 'POST',
          extraHeaders: {
            'Idempotency-Key': requestKey,
          },
          body: JSON.stringify({
            name: input.name,
            parent_id: input.parentId ?? null,
            request_key: requestKey,
            content_b64: input.contentB64,
          }),
        },
      );
      return {
        created: Boolean(data.created),
        nodeId: String(data.node_id),
        documentId: String(data.document_id),
        etag: etag || String(data.etag ?? ''),
        sourceSha256: String(data.source_sha256 ?? ''),
        sourceBlobId: String(data.source_blob_id ?? ''),
        losses: (data.losses as readonly ImportLoss[]) ?? [],
        board: data.board as Board,
      };
    },

    async exportBoard(nodeId, input) {
      const { data } = await requestJson<Record<string, unknown>>(
        `/boards/${encodeURIComponent(nodeId)}/export`,
        {
          method: 'POST',
          body: JSON.stringify({
            format: input.format,
            ...(input.direction ? { direction: input.direction } : {}),
          }),
        },
      );
      return {
        format: data.format as 'svg' | 'json' | 'mermaid',
        mimeType: String(data.mime_type),
        content: String(data.content),
      };
    },

    async listComments(nodeId) {
      const { data } = await requestJson<readonly Record<string, unknown>[]>(
        `/boards/${encodeURIComponent(nodeId)}/comments`,
        { method: 'GET' },
      );
      return data.map(mapComment);
    },

    async createComment(nodeId, input) {
      const { data } = await requestJson<Record<string, unknown>>(
        `/boards/${encodeURIComponent(nodeId)}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({
            target_type: input.targetType,
            target_id: input.targetId ?? null,
            anchor_x: input.anchorX ?? 0,
            anchor_y: input.anchorY ?? 0,
            body: input.body,
          }),
        },
      );
      return mapComment(data);
    },

    async updateComment(nodeId, commentId, input) {
      const { data } = await requestJson<Record<string, unknown>>(
        `/boards/${encodeURIComponent(nodeId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...(input.body !== undefined ? { body: input.body } : {}),
            ...(input.resolved !== undefined ? { resolved: input.resolved } : {}),
          }),
        },
      );
      return mapComment(data);
    },
  };
}

function mapComment(raw: Record<string, unknown>): BoardComment {
  return {
    id: String(raw.id),
    documentId: String(raw.document_id),
    targetType: raw.target_type as BoardComment['targetType'],
    targetId: raw.target_id !== null && raw.target_id !== undefined ? String(raw.target_id) : null,
    anchorX: Number(raw.anchor_x ?? 0),
    anchorY: Number(raw.anchor_y ?? 0),
    authorType: String(raw.author_type ?? ''),
    authorId: String(raw.author_id ?? ''),
    body: String(raw.body ?? ''),
    resolvedAt: raw.resolved_at !== null && raw.resolved_at !== undefined ? String(raw.resolved_at) : null,
    createdAt: String(raw.created_at ?? ''),
    updatedAt: String(raw.updated_at ?? ''),
  };
}
