<?php

declare(strict_types=1);

return [
    'prefix' => env('BOARD_ROUTE_PREFIX', 'api/vaulter-board/v1'),
    'commands' => (bool) env('BOARD_COMMANDS_ENABLED', true),
    'max_body_bytes' => (int) env('BOARD_MAX_BODY_BYTES', 2 * 1024 * 1024),
    'max_import_bytes' => (int) env('BOARD_MAX_IMPORT_BYTES', 32 * 1024 * 1024),
    'max_snapshot_bytes' => (int) env('BOARD_MAX_SNAPSHOT_BYTES', 16 * 1024 * 1024),
    'replay_seconds' => (int) env('BOARD_REPLAY_SECONDS', 86_400),
    'import_stale_seconds' => (int) env('BOARD_IMPORT_STALE_SECONDS', 300),
    'limits' => [
        'max_nodes' => (int) env('BOARD_MAX_NODES', 5_000),
        'max_edges' => (int) env('BOARD_MAX_EDGES', 10_000),
        'max_groups' => (int) env('BOARD_MAX_GROUPS', 1_000),
        'max_group_depth' => (int) env('BOARD_MAX_GROUP_DEPTH', 32),
        'max_batch_ops' => (int) env('BOARD_MAX_BATCH_OPS', 200),
        'max_text_length' => (int) env('BOARD_MAX_TEXT_LENGTH', 20_000),
        'max_label_length' => (int) env('BOARD_MAX_LABEL_LENGTH', 2_000),
        'max_applied_command_ids' => (int) env('BOARD_MAX_APPLIED_COMMAND_IDS', 1_000),
    ],
];
