export { default as VaulterBoard } from './Board.vue';

export const BOARD_VIEWER_KEY = 'vaulter/board';
export const BOARD_STATIC_VIEWER_KEY = 'vaulter/board-static';
export const BOARD_MIME_TYPES = [
  'application/vnd.vaulter.board+json',
  'application/vnd.ms-visio.drawing',
] as const;
