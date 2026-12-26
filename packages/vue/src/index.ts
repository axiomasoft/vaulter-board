import './style.css';

export { default as VaulterBoard } from './Board.vue';
export {
  BoardApiError,
  createBoardClient,
  type BoardBatchResponse,
  type BoardClient,
  type BoardClientOptions,
  type BoardComment,
  type BoardExportResponse,
  type BoardImportResponse,
  type BoardSnapshotEnvelope,
  type BoardTemplate,
  type ProblemDetails,
} from './api/client.ts';

export const BOARD_VIEWER_KEY = 'vaulter/board';
export const BOARD_STATIC_VIEWER_KEY = 'vaulter/board-static';
export const BOARD_MIME_TYPES = [
  'application/vnd.vaulter.board+json',
  'application/vnd.ms-visio.drawing',
] as const;
