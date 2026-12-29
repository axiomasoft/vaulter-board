<?php

declare(strict_types=1);

namespace Vaulter\Board\Http;

use Vaulter\Contracts\Routing\RouteLabelSource;

final class BoardRouteLabelSource implements RouteLabelSource
{
    public function operations(): array
    {
        return [
            'vaulter.board.v1.boards.store' => 'board_create',
            'vaulter.board.v1.boards.import_vsdx' => 'board_import_vsdx',
            'vaulter.board.v1.boards.show' => 'board_read',
            'vaulter.board.v1.batches.commit' => 'board_batch_commit',
            'vaulter.board.v1.boards.outline' => 'board_outline',
            'vaulter.board.v1.boards.export' => 'board_export',
            'vaulter.board.v1.comments.index' => 'board_comments_list',
            'vaulter.board.v1.comments.store' => 'board_comments_create',
            'vaulter.board.v1.comments.update' => 'board_comments_update',
        ];
    }

    public function operationPaths(): array
    {
        return [
            ['methods' => ['POST'], 'pattern' => 'drives/{id}/boards', 'operation' => 'board_create'],
            ['methods' => ['POST'], 'pattern' => 'drives/{id}/boards/import-vsdx', 'operation' => 'board_import_vsdx'],
            ['methods' => ['GET'], 'pattern' => 'boards/{id}', 'operation' => 'board_read'],
            ['methods' => ['POST'], 'pattern' => 'boards/{id}/batches', 'operation' => 'board_batch_commit'],
            ['methods' => ['GET'], 'pattern' => 'boards/{id}/outline', 'operation' => 'board_outline'],
            ['methods' => ['POST'], 'pattern' => 'boards/{id}/export', 'operation' => 'board_export'],
            ['methods' => ['GET'], 'pattern' => 'boards/{id}/comments', 'operation' => 'board_comments_list'],
            ['methods' => ['POST'], 'pattern' => 'boards/{id}/comments', 'operation' => 'board_comments_create'],
            ['methods' => ['PATCH'], 'pattern' => 'boards/{id}/comments/{id}', 'operation' => 'board_comments_update'],
        ];
    }

    public function throttled(): array
    {
        return [
            'vaulter.board.v1.boards.store' => 'board.create',
            'vaulter.board.v1.boards.import_vsdx' => 'board.import',
            'vaulter.board.v1.batches.commit' => 'board.batch',
            'vaulter.board.v1.boards.export' => 'board.export',
            'vaulter.board.v1.comments.store' => 'board.comment',
        ];
    }
}
