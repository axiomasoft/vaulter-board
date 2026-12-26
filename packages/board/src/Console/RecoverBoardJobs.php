<?php

declare(strict_types=1);

namespace Vaulter\Board\Console;

use Illuminate\Console\Command;
use Illuminate\Database\Connection;
use Override;
use Vaulter\Board\Operations\BoardOperations;
use Vaulter\Board\Support\BoardClock;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Media\Contracts\Cas\BlobPins;
use Vaulter\Schema\SchemaHelpers;

final class RecoverBoardJobs extends Command
{
    #[Override]
    protected $signature = 'vaulter-board:recover';

    #[Override]
    protected $description = 'Expire old board command idempotency receipts and recover interrupted board imports';

    public function handle(VaulterDatabase $database, SchemaHelpers $schema, BlobPins $pins): int
    {
        $commandsTable = $schema->table('board_commands');
        $importsTable = $schema->table('board_imports');
        $staleConfig = config('vaulter-board.import_stale_seconds', 300);
        $staleSeconds = is_int($staleConfig) && $staleConfig > 0 ? $staleConfig : 300;

        $expiredCount = 0;
        $recoveredImports = 0;

        $database->transaction(function (Connection $db) use (
            $commandsTable,
            $importsTable,
            $staleSeconds,
            $pins,
            &$expiredCount,
            &$recoveredImports,
        ): void {
            $now = BoardClock::nowExpr($db);

            $expiredRows = $db->table($commandsTable)
                ->whereIn('state', ['committed', 'rejected'])
                ->where('replay_until', '<=', $now)
                ->orderBy('replay_until')
                ->limit(100)
                ->lockForUpdate()
                ->get(['id']);

            if ($expiredRows->isNotEmpty()) {
                $ids = [];
                foreach ($expiredRows as $row) {
                    if (is_string($row->id ?? null) || is_int($row->id ?? null)) {
                        $ids[] = (string) $row->id;
                    }
                }
                if ($ids !== []) {
                    $expiredCount = $db->table($commandsTable)
                        ->whereIn('id', $ids)
                        ->update([
                            'state' => 'expired',
                            'operations_json' => null,
                            'error_code' => null,
                            'updated_at' => $now,
                        ]);
                }
            }

            $staleCutoff = BoardClock::offsetTimestamp($db, -$staleSeconds);
            $staleImports = $db->table($importsTable)
                ->where('state', 'processing')
                ->where('updated_at', '<=', $staleCutoff)
                ->orderBy('updated_at')
                ->limit(100)
                ->lockForUpdate()
                ->get(['id', 'source_blob_id']);

            if ($staleImports->isNotEmpty()) {
                $staleIds = [];
                foreach ($staleImports as $row) {
                    $importId = is_string($row->id ?? null) || is_int($row->id ?? null) ? (string) $row->id : '';
                    if ($importId === '') {
                        continue;
                    }
                    $blobId = is_string($row->source_blob_id ?? null) || is_int($row->source_blob_id ?? null)
                        ? (string) $row->source_blob_id
                        : '';
                    if ($blobId !== '') {
                        $pins->unpin($blobId, BoardOperations::IMPORT_PIN_OWNER, $importId);
                    }
                    $staleIds[] = $importId;
                }
                if ($staleIds !== []) {
                    $recoveredImports = $db->table($importsTable)
                        ->whereIn('id', $staleIds)
                        ->update([
                            'state' => 'failed',
                            'updated_at' => $now,
                        ]);
                }
            }
        });

        $this->info('Expired '.$expiredCount.' board command receipt(s) and recovered '.$recoveredImports.' stale import(s).');

        return self::SUCCESS;
    }
}
