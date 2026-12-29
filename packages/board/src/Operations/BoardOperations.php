<?php

declare(strict_types=1);

namespace Vaulter\Board\Operations;

use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use stdClass;
use Throwable;
use Vaulter\Board\Content\BoardCodec;
use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Exchange\BoardExporter;
use Vaulter\Board\Exchange\VsdxImporter;
use Vaulter\Board\Graph\BoardGraphEngine;
use Vaulter\Board\Support\BoardCanonicalJson;
use Vaulter\Board\Support\BoardClock;
use Vaulter\Board\Support\BoardEtag;
use Vaulter\Board\Support\BoardHostKey;
use Vaulter\Board\Support\BoardTemplates;
use Vaulter\Board\Types\BoardDocumentType;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Documents\Contracts\AtomicDocumentMutation;
use Vaulter\Documents\Contracts\LockedDocumentMutation;
use Vaulter\Documents\Data\Snapshots\DocumentSnapshot;
use Vaulter\Documents\DocumentsManager;
use Vaulter\Documents\Exceptions\InvalidDocumentContentException;
use Vaulter\Documents\Exceptions\NotADocumentException;
use Vaulter\Drive\Enums\Access\Ability;
use Vaulter\Drive\Exceptions\Access\PermissionDeniedException;
use Vaulter\Drive\Exceptions\Nodes\InvalidNodeNameException;
use Vaulter\Drive\Exceptions\Nodes\NodeNameConflictException;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;
use Vaulter\Drive\Exceptions\Profiles\ProfileRestrictionException;
use Vaulter\Drive\Operations\DriveContext;
use Vaulter\Drive\Operations\NodeEditAccess;
use Vaulter\Drive\Vaulter;
use Vaulter\Media\Contracts\Cas\BlobPins;
use Vaulter\Media\Contracts\Cas\BlobStore;
use Vaulter\Media\Contracts\Cas\ContentStore;
use Vaulter\Media\Contracts\Cas\StagedObject;
use Vaulter\Media\ValueObjects\Cas\BlobScope;
use Vaulter\Schema\SchemaHelpers;

final readonly class BoardOperations
{
    public const string IMPORT_PIN_OWNER = 'board.import_source';

    public function __construct(
        private VaulterDatabase $database,
        private DocumentsManager $documents,
        private AtomicDocumentMutation $mutations,
        private Vaulter $vaulter,
        private NodeEditAccess $editAccess,
        private BlobStore $blobs,
        private ContentStore $contentStore,
        private BlobPins $pins,
        private SchemaHelpers $schema,
        private BoardCodec $codec,
        private BoardGraphEngine $engine,
        private VsdxImporter $importer,
        private BoardExporter $exporter,
    ) {}

    /**
     * Create a new native Vaulter Board document in the given drive.
     *
     * @return array<string, mixed>
     */
    public function create(
        DriveContext $context,
        string $name,
        ?string $parentId = null,
        string $template = 'blank',
    ): array {
        $trimmedName = trim($name);
        if ($trimmedName === '' || strlen($trimmedName) > 255) {
            throw new BoardProblem('invalid_name', 422, 'Board name must be between 1 and 255 characters.');
        }

        $initialBoard = BoardTemplates::build($template);

        try {
            $createdNode = $this->documents->forContext($context)->create(
                name: $trimmedName,
                type: BoardDocumentType::KEY,
                content: $initialBoard,
                parent: $parentId,
            );
            $snapshot = $this->documents->forContext($context)->content($createdNode->id);
        } catch (NodeNameConflictException) {
            throw new BoardProblem('name_conflict', 409, 'A node with that name already exists in the destination folder.');
        } catch (PermissionDeniedException|ProfileRestrictionException) {
            throw new BoardProblem('permission_denied', 403, 'You do not have permission to create boards in this drive.');
        } catch (NodeNotFoundException) {
            throw new BoardProblem('resource_unavailable', 404, 'Target drive or folder is unavailable.');
        } catch (InvalidNodeNameException|InvalidDocumentContentException) {
            throw new BoardProblem('invalid_payload', 422, 'Invalid board name or template content.');
        }

        $boardArray = $snapshot->content->toArray();
        $tenantId = BoardHostKey::column($context->operation->tenant->id);

        $this->database->transaction(function (Connection $db) use ($snapshot, $tenantId, $boardArray): void {
            $this->upsertProjection(
                db: $db,
                documentId: $snapshot->documentId,
                tenantId: $tenantId,
                generation: $snapshot->epoch,
                position: $snapshot->stateVersion,
                board: $boardArray,
            );
        });

        $etag = BoardEtag::format($createdNode->id, $snapshot->epoch, $snapshot->stateVersion);

        return [
            'node_id' => $createdNode->id,
            'document_id' => $snapshot->documentId,
            'name' => $createdNode->name,
            'etag' => $etag,
            'generation' => $snapshot->epoch,
            'position' => $snapshot->stateVersion,
            'editable' => $snapshot->editable,
            'board' => $boardArray,
        ];
    }

    /**
     * Read board snapshot with pre-read AND post-read ACL checks (TOCTOU guard) and 404 masking.
     *
     * @return array<string, mixed>
     */
    public function show(DriveContext $context, string $nodeId): array
    {
        $this->assertNodeAbility($context, $nodeId, Ability::View);
        $snapshot = $this->loadBoardSnapshot($context, $nodeId);
        // Post-read ACL re-check prevents TOCTOU disclosure.
        $this->assertNodeAbility($context, $nodeId, Ability::View);

        $etag = BoardEtag::format($nodeId, $snapshot->epoch, $snapshot->stateVersion);

        return [
            'node_id' => $nodeId,
            'document_id' => $snapshot->documentId,
            'etag' => $etag,
            'generation' => $snapshot->epoch,
            'position' => $snapshot->stateVersion,
            'editable' => $snapshot->editable && $this->editAccess->canEdit($context, $nodeId),
            'board' => $snapshot->content->toArray(),
        ];
    }

    /**
     * Atomically apply a batch of board commands inside AtomicDocumentMutation::run().
     *
     * @param  list<array<string, mixed>> $ops
     * @return array<string, mixed>
     */
    public function commitBatch(
        DriveContext $context,
        string $nodeId,
        string $batchId,
        ?string $ifMatch,
        array $ops,
        ?int $expectedVersion = null,
    ): array {
        if (!config()->boolean('vaulter-board.commands', true)) {
            throw new BoardProblem('commands_disabled', 422, 'Board write commands are disabled.');
        }
        if ($ifMatch === null || trim($ifMatch) === '') {
            throw new BoardProblem('precondition_required', 428, 'An If-Match or X-Vaulter-If-Match header is required.');
        }
        if (trim($batchId) === '' || strlen($batchId) > 255) {
            throw new BoardProblem('invalid_command_id', 422, 'Batch identifier must be between 1 and 255 characters.');
        }
        if (!$this->editAccess->canEdit($context, $nodeId)) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        $fingerprint = BoardCanonicalJson::sha256([
            'node_id' => $nodeId,
            'batch_id' => $batchId,
            'ops' => $ops,
        ]);

        $actorRef = $context->actor->ref();
        $tenantId = BoardHostKey::column($context->operation->tenant->id);
        $subjectType = $actorRef->type;
        $subjectId = BoardHostKey::column($actorRef->id);
        $replaySeconds = $this->intConfig('vaulter-board.replay_seconds', 86_400);
        $commandsTable = $this->schema->table('board_commands');

        try {
            $result = $this->mutations->run($context, $nodeId, function (LockedDocumentMutation $locked) use (
                $nodeId,
                $batchId,
                $ifMatch,
                $ops,
                $expectedVersion,
                $fingerprint,
                $tenantId,
                $subjectType,
                $subjectId,
                $replaySeconds,
                $commandsTable,
            ): array {
                $state = $locked->snapshot();
                if ($state->type !== BoardDocumentType::KEY) {
                    throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
                }

                $db = $locked->connection();
                $scope = [
                    'tenant_id' => $tenantId,
                    'subject_type' => $subjectType,
                    'subject_id' => $subjectId,
                    'document_id' => $state->documentId,
                    'batch_id' => $batchId,
                ];

                $existing = $db->table($commandsTable)->where($scope)->lockForUpdate()->first();
                if ($existing instanceof stdClass) {
                    $storedFingerprint = is_string($existing->fingerprint ?? null) ? $existing->fingerprint : '';
                    if (!hash_equals($storedFingerprint, $fingerprint)) {
                        throw new BoardProblem(
                            'idempotency_payload_mismatch',
                            409,
                            'Idempotency key was already used with a different command payload.',
                        );
                    }
                    $existingState = is_string($existing->state ?? null) ? $existing->state : '';
                    if ($existingState === 'rejected') {
                        $errCode = is_string($existing->error_code ?? null) ? $existing->error_code : 'invalid_op';
                        throw new BoardProblem($errCode, 422, 'Command batch was previously rejected.');
                    }

                    $currentBoard = $state->content->toArray();
                    $etag = BoardEtag::format($nodeId, $state->generation, $state->position);

                    return [
                        'status' => 'replayed',
                        'batch_id' => $batchId,
                        'receipt_id' => is_string($existing->receipt_id ?? null) ? $existing->receipt_id : '',
                        'etag' => $etag,
                        'generation' => $state->generation,
                        'position' => $state->position,
                        'board' => $currentBoard,
                    ];
                }

                $parsedMatch = BoardEtag::parse($ifMatch, $nodeId);
                if ($parsedMatch === null
                    || $parsedMatch['generation'] !== $state->generation
                    || $parsedMatch['position'] !== $state->position) {
                    throw new BoardProblem(
                        'precondition_failed',
                        412,
                        'The board ETag does not match the current document version.',
                        meta: ['current_etag' => BoardEtag::format($nodeId, $state->generation, $state->position)],
                    );
                }

                $currentBoard = $state->content->toArray();
                $currentVersion = is_int($currentBoard['version'] ?? null) ? $currentBoard['version'] : 0;
                if ($expectedVersion !== null && $expectedVersion !== $currentVersion) {
                    throw new BoardProblem(
                        'version_conflict',
                        409,
                        'Expected board version '.$expectedVersion.', actual version is '.$currentVersion.'.',
                    );
                }

                $nextBoard = $this->engine->applyBatch($currentBoard, $batchId, $ops);
                $encodedContent = $this->codec->decode($nextBoard, BoardCodec::SCHEMA_VERSION);
                $updatedState = $locked->replace($encodedContent, $state->position);

                $commandId = (string) Str::uuid7();
                $receiptId = (string) Str::uuid7();
                $nowExpr = BoardClock::nowExpr($db);

                $db->table($commandsTable)->insert($scope + [
                    'id' => $commandId,
                    'fingerprint' => $fingerprint,
                    'generation' => $updatedState->generation,
                    'base_position' => $state->position,
                    'state' => 'committed',
                    'operations_json' => BoardCanonicalJson::encode($ops),
                    'receipt_id' => $receiptId,
                    'committed_position' => $updatedState->position,
                    'error_code' => null,
                    'replay_until' => BoardClock::offsetTimestamp($db, $replaySeconds),
                    'created_at' => $nowExpr,
                    'updated_at' => $nowExpr,
                ]);

                $this->upsertProjection(
                    db: $db,
                    documentId: $updatedState->documentId,
                    tenantId: $tenantId,
                    generation: $updatedState->generation,
                    position: $updatedState->position,
                    board: $nextBoard,
                );

                $etag = BoardEtag::format($nodeId, $updatedState->generation, $updatedState->position);

                return [
                    'status' => 'committed',
                    'batch_id' => $batchId,
                    'receipt_id' => $receiptId,
                    'etag' => $etag,
                    'generation' => $updatedState->generation,
                    'position' => $updatedState->position,
                    'board' => $nextBoard,
                ];
            });
        } catch (NodeNotFoundException) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        return $result;
    }

    /**
     * Read structured AI/search-ready board outline with pre- and post-read ACL checks.
     *
     * @return array<string, mixed>
     */
    public function outline(DriveContext $context, string $nodeId): array
    {
        $this->assertNodeAbility($context, $nodeId, Ability::View);
        $snapshot = $this->loadBoardSnapshot($context, $nodeId);
        $tenantId = BoardHostKey::column($context->operation->tenant->id);
        $projectionsTable = $this->schema->table('board_projections');

        $row = $this->database->connection()->table($projectionsTable)
            ->where('document_id', $snapshot->documentId)
            ->where('tenant_id', $tenantId)
            ->where('generation', $snapshot->epoch)
            ->where('position', $snapshot->stateVersion)
            ->first(['outline_json']);

        $outline = null;
        if ($row instanceof stdClass && is_string($row->outline_json ?? null)) {
            $decoded = json_decode($row->outline_json, true);
            if (is_array($decoded)) {
                /** @var array<string, mixed> $decoded */
                $outline = $decoded;
            }
        }
        if ($outline === null) {
            $summary = $this->engine->summarize($snapshot->content->toArray());
            $outline = $summary['outline'];
        }

        $this->assertNodeAbility($context, $nodeId, Ability::View);

        return $outline;
    }

    /**
     * Import a Visio .vsdx archive, pinning original bytes in Vaulter Media with SHA-256 and idempotency.
     *
     * @return array<string, mixed>
     */
    public function importVsdx(
        DriveContext $context,
        string $name,
        string $rawBytes,
        string $requestKey,
        ?string $parentId = null,
    ): array {
        $trimmedName = trim($name);
        if ($trimmedName === '' || strlen($trimmedName) > 255) {
            throw new BoardProblem('invalid_name', 422, 'Board name must be between 1 and 255 characters.');
        }
        if (trim($requestKey) === '' || strlen($requestKey) > 255) {
            throw new BoardProblem('invalid_command_id', 422, 'Request key must be between 1 and 255 characters.');
        }
        $maxImportBytes = $this->intConfig('vaulter-board.max_import_bytes', 32 * 1024 * 1024);
        if (strlen($rawBytes) > $maxImportBytes) {
            throw new BoardProblem('payload_too_large', 413, 'VSDX archive exceeds maximum import byte budget.');
        }

        $actor = $context->actor->authorizable();
        if ($actor === null) {
            throw new BoardProblem('resource_unavailable', 404, 'Target drive is unavailable.');
        }

        $sourceSha256 = hash('sha256', $rawBytes);
        $fingerprint = BoardCanonicalJson::sha256([
            'drive_id' => $context->operation->scope->id,
            'parent_id' => $parentId,
            'name' => $trimmedName,
            'source_format' => 'vsdx',
            'source_sha256' => $sourceSha256,
        ]);

        $actorRef = $context->actor->ref();
        $tenantId = BoardHostKey::column($context->operation->tenant->id);
        $subjectType = $actorRef->type;
        $subjectId = BoardHostKey::column($actorRef->id);
        $importsTable = $this->schema->table('board_imports');
        $scope = [
            'tenant_id' => $tenantId,
            'subject_type' => $subjectType,
            'subject_id' => $subjectId,
            'request_key' => $requestKey,
        ];

        $existing = $this->database->connection()->table($importsTable)->where($scope)->first();
        if ($existing instanceof stdClass) {
            return $this->replayImport($context, $existing, $fingerprint);
        }

        // Parse and validate VSDX completely before creating any Drive node or blob.
        $parsed = $this->importer->import($rawBytes);

        $importId = (string) Str::uuid7();
        $staged = $this->stageBytes($rawBytes);
        $sourceBlobId = null;

        try {
            $claimed = $this->database->transaction(function (Connection $db) use (
                $context,
                $importsTable,
                $scope,
                $importId,
                $sourceSha256,
                $fingerprint,
                $parsed,
                $staged,
                &$sourceBlobId,
            ): array {
                $lockedExisting = $db->table($importsTable)->where($scope)->lockForUpdate()->first();
                if ($lockedExisting instanceof stdClass) {
                    return ['replay' => $this->replayImport($context, $lockedExisting, $fingerprint)];
                }

                $blob = $this->blobs->commitStaged(
                    $staged,
                    BlobScope::forUpload('tenant', $context->operation->tenant->id, $context->operation->scope->id),
                );
                $sourceBlobId = $blob->id;

                $nowExpr = BoardClock::nowExpr($db);
                $db->table($importsTable)->insert($scope + [
                    'id' => $importId,
                    'document_id' => null,
                    'source_format' => 'vsdx',
                    'source_blob_id' => $blob->id,
                    'source_sha256' => $sourceSha256,
                    'loss_report_json' => BoardCanonicalJson::encode($parsed['losses']),
                    'state' => 'processing',
                    'fingerprint' => $fingerprint,
                    'created_at' => $nowExpr,
                    'updated_at' => $nowExpr,
                ]);

                $this->pins->pin($blob->id, self::IMPORT_PIN_OWNER, $importId);

                return ['claimed' => true];
            });
        } finally {
            $staged->discard();
        }

        if (isset($claimed['replay'])) {
            /** @var array<string, mixed> $replay */
            $replay = $claimed['replay'];

            return $replay;
        }

        try {
            $createdNode = $this->documents->forContext($context)->create(
                name: $trimmedName,
                type: BoardDocumentType::KEY,
                content: $parsed['board'],
                parent: $parentId,
            );
            $snapshot = $this->documents->forContext($context)->content($createdNode->id);
        } catch (NodeNameConflictException) {
            $this->markImportFailed($importId, $sourceBlobId);
            throw new BoardProblem('name_conflict', 409, 'A node with that name already exists in the destination folder.');
        } catch (PermissionDeniedException|ProfileRestrictionException) {
            $this->markImportFailed($importId, $sourceBlobId);
            throw new BoardProblem('permission_denied', 403, 'You do not have permission to import boards in this drive.');
        } catch (NodeNotFoundException) {
            $this->markImportFailed($importId, $sourceBlobId);
            throw new BoardProblem('resource_unavailable', 404, 'Target drive or folder is unavailable.');
        } catch (InvalidNodeNameException|InvalidDocumentContentException) {
            $this->markImportFailed($importId, $sourceBlobId);
            throw new BoardProblem('invalid_payload', 422, 'Invalid board name or imported content.');
        } catch (Throwable $error) {
            $this->markImportFailed($importId, $sourceBlobId);
            throw $error;
        }

        $boardArray = $snapshot->content->toArray();
        $this->database->transaction(function (Connection $db) use ($importsTable, $importId, $snapshot, $tenantId, $boardArray): void {
            $nowExpr = BoardClock::nowExpr($db);
            $db->table($importsTable)->where('id', $importId)->update([
                'document_id' => $snapshot->documentId,
                'state' => 'succeeded',
                'updated_at' => $nowExpr,
            ]);
            $this->upsertProjection(
                db: $db,
                documentId: $snapshot->documentId,
                tenantId: $tenantId,
                generation: $snapshot->epoch,
                position: $snapshot->stateVersion,
                board: $boardArray,
            );
        });

        $etag = BoardEtag::format($createdNode->id, $snapshot->epoch, $snapshot->stateVersion);

        return [
            'created' => true,
            'import_id' => $importId,
            'node_id' => $createdNode->id,
            'document_id' => $snapshot->documentId,
            'etag' => $etag,
            'source_format' => 'vsdx',
            'source_sha256' => $sourceSha256,
            'source_blob_id' => $sourceBlobId,
            'losses' => $parsed['losses'],
            'board' => $boardArray,
        ];
    }

    /**
     * Export a board as SVG, canonical JSON, or Mermaid (requires Ability::Download pre- and post-read).
     *
     * @return array{format: string, mime_type: string, content: string}
     */
    public function export(DriveContext $context, string $nodeId, string $format, string $direction = 'LR'): array
    {
        $this->assertNodeAbility($context, $nodeId, Ability::Download);
        $snapshot = $this->loadBoardSnapshot($context, $nodeId);
        $exported = $this->exporter->export($snapshot->content->toArray(), $format, $direction);
        $this->assertNodeAbility($context, $nodeId, Ability::Download);

        return $exported;
    }

    /**
     * List tenant-scoped anchored comments for a board.
     *
     * @return list<array<string, mixed>>
     */
    public function listComments(DriveContext $context, string $nodeId): array
    {
        $this->assertNodeAbility($context, $nodeId, Ability::View);
        $snapshot = $this->loadBoardSnapshot($context, $nodeId);
        $tenantId = BoardHostKey::column($context->operation->tenant->id);
        $commentsTable = $this->schema->table('board_comments');

        $rows = $this->database->connection()->table($commentsTable)
            ->where('tenant_id', $tenantId)
            ->where('document_id', $snapshot->documentId)
            ->orderBy('created_at')
            ->get();

        $this->assertNodeAbility($context, $nodeId, Ability::View);

        $out = [];
        foreach ($rows as $row) {
            $out[] = $this->serializeComment($row);
        }

        return $out;
    }

    /**
     * Create an anchored comment on a board node, edge, group, or region.
     *
     * @return array<string, mixed>
     */
    public function createComment(
        DriveContext $context,
        string $nodeId,
        string $targetType,
        ?string $targetId,
        float $anchorX,
        float $anchorY,
        string $body,
    ): array {
        if (!in_array($targetType, ['node', 'edge', 'group', 'region'], true)) {
            throw new BoardProblem('invalid_payload', 422, 'Comment target_type must be node, edge, group, or region.');
        }
        $trimmedBody = trim($body);
        if ($trimmedBody === '' || strlen($trimmedBody) > 10_000) {
            throw new BoardProblem('invalid_payload', 422, 'Comment body must be between 1 and 10000 characters.');
        }
        if (!is_finite($anchorX) || !is_finite($anchorY)) {
            throw new BoardProblem('invalid_geometry', 422, 'Comment anchor coordinates must be finite.');
        }

        $this->assertCanComment($context, $nodeId);
        $snapshot = $this->loadBoardSnapshot($context, $nodeId);

        if ($targetType !== 'region' && ($targetId === null || trim($targetId) === '')) {
            throw new BoardProblem('invalid_payload', 422, 'Comment target_id is required for target_type "'.$targetType.'".');
        }

        $actorRef = $context->actor->ref();
        $tenantId = BoardHostKey::column($context->operation->tenant->id);
        $authorId = BoardHostKey::column($actorRef->id);
        $commentId = (string) Str::uuid7();
        $commentsTable = $this->schema->table('board_comments');

        /** @var array<string, mixed> $created */
        $created = $this->database->transaction(function (Connection $db) use (
            $commentsTable,
            $commentId,
            $tenantId,
            $snapshot,
            $targetType,
            $targetId,
            $anchorX,
            $anchorY,
            $actorRef,
            $authorId,
            $trimmedBody,
        ): array {
            $now = BoardClock::nowTimestamp($db);
            $db->table($commentsTable)->insert([
                'id' => $commentId,
                'tenant_id' => $tenantId,
                'document_id' => $snapshot->documentId,
                'target_type' => $targetType,
                'target_id' => $targetId,
                'anchor_x' => $anchorX,
                'anchor_y' => $anchorY,
                'author_type' => $actorRef->type,
                'author_id' => $authorId,
                'body' => $trimmedBody,
                'resolved_at' => null,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            $row = $db->table($commentsTable)->where('id', $commentId)->first();
            if (!$row instanceof stdClass) {
                throw new BoardProblem('runtime_failed', 503, 'Unable to read back created comment.', retryable: true);
            }

            return $this->serializeComment($row);
        });

        return $created;
    }

    /**
     * Update body or resolve/reopen an anchored board comment.
     *
     * @return array<string, mixed>
     */
    public function updateComment(
        DriveContext $context,
        string $nodeId,
        string $commentId,
        ?string $body,
        ?bool $resolved,
    ): array {
        if ($body === null && $resolved === null) {
            throw new BoardProblem('invalid_payload', 422, 'At least one of body or resolved must be supplied.');
        }
        $trimmedBody = null;
        if ($body !== null) {
            $trimmedBody = trim($body);
            if ($trimmedBody === '' || strlen($trimmedBody) > 10_000) {
                throw new BoardProblem('invalid_payload', 422, 'Comment body must be between 1 and 10000 characters.');
            }
        }

        $this->assertCanComment($context, $nodeId);
        $snapshot = $this->loadBoardSnapshot($context, $nodeId);
        $tenantId = BoardHostKey::column($context->operation->tenant->id);
        $commentsTable = $this->schema->table('board_comments');

        /** @var array<string, mixed> $updated */
        $updated = $this->database->transaction(function (Connection $db) use (
            $commentsTable,
            $commentId,
            $tenantId,
            $snapshot,
            $trimmedBody,
            $resolved,
        ): array {
            $row = $db->table($commentsTable)
                ->where('id', $commentId)
                ->where('tenant_id', $tenantId)
                ->where('document_id', $snapshot->documentId)
                ->lockForUpdate()
                ->first();

            if (!$row instanceof stdClass) {
                throw new BoardProblem('resource_unavailable', 404, 'Comment not found.');
            }

            $now = BoardClock::nowTimestamp($db);
            $patch = ['updated_at' => $now];
            if ($trimmedBody !== null) {
                $patch['body'] = $trimmedBody;
            }
            if ($resolved !== null) {
                $patch['resolved_at'] = $resolved ? $now : null;
            }

            $db->table($commentsTable)
                ->where('id', $commentId)
                ->where('tenant_id', $tenantId)
                ->where('document_id', $snapshot->documentId)
                ->update($patch);

            $fresh = $db->table($commentsTable)->where('id', $commentId)->first();
            if (!$fresh instanceof stdClass) {
                throw new BoardProblem('resource_unavailable', 404, 'Comment not found.');
            }

            return $this->serializeComment($fresh);
        });

        return $updated;
    }

    /**
     * @param array<string, mixed> $board
     */
    private function upsertProjection(
        Connection $db,
        string $documentId,
        int|string $tenantId,
        int $generation,
        int $position,
        array $board,
    ): void {
        $summary = $this->engine->summarize($board);
        $table = $this->schema->table('board_projections');
        $payload = [
            'tenant_id' => $tenantId,
            'generation' => $generation,
            'position' => $position,
            'node_count' => $summary['node_count'],
            'edge_count' => $summary['edge_count'],
            'group_count' => $summary['group_count'],
            'frame_count' => $summary['frame_count'],
            'search_text' => $summary['search_text'],
            'outline_json' => BoardCanonicalJson::encode($summary['outline']),
            'updated_at' => BoardClock::nowExpr($db),
        ];

        $updated = $db->table($table)->where('document_id', $documentId)->update($payload);
        if ($updated === 0) {
            $db->table($table)->insert(['document_id' => $documentId] + $payload);
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function replayImport(DriveContext $context, stdClass $row, string $fingerprint): array
    {
        $storedFingerprint = is_string($row->fingerprint ?? null) ? $row->fingerprint : '';
        if (!hash_equals($storedFingerprint, $fingerprint)) {
            throw new BoardProblem(
                'idempotency_payload_mismatch',
                409,
                'Import request_key was already used with different arguments.',
            );
        }
        $state = is_string($row->state ?? null) ? $row->state : '';
        if ($state === 'processing') {
            throw new BoardProblem('import_in_progress', 409, 'Import request is currently being processed.', retryable: true);
        }
        if ($state === 'failed') {
            throw new BoardProblem('import_failed', 422, 'Previous import attempt failed.');
        }

        $docId = is_string($row->document_id ?? null) || is_int($row->document_id ?? null) ? (string) $row->document_id : '';
        $documentsTable = $this->schema->table('documents');
        $docRow = $this->database->connection()->table($documentsTable)->where('id', $docId)->first(['node_id']);
        $nodeId = $docRow instanceof stdClass && (is_string($docRow->node_id ?? null) || is_int($docRow->node_id ?? null))
            ? (string) $docRow->node_id
            : '';
        if ($nodeId === '') {
            throw new BoardProblem('resource_unavailable', 404, 'Imported board node is no longer available.');
        }

        $snapshot = $this->loadBoardSnapshot($context, $nodeId);
        $losses = [];
        if (is_string($row->loss_report_json ?? null)) {
            $decoded = json_decode($row->loss_report_json, true);
            if (is_array($decoded)) {
                $losses = $decoded;
            }
        }

        return [
            'created' => false,
            'import_id' => is_string($row->id ?? null) ? $row->id : '',
            'node_id' => $nodeId,
            'document_id' => $snapshot->documentId,
            'etag' => BoardEtag::format($nodeId, $snapshot->epoch, $snapshot->stateVersion),
            'source_format' => is_string($row->source_format ?? null) ? $row->source_format : 'vsdx',
            'source_sha256' => is_string($row->source_sha256 ?? null) ? $row->source_sha256 : '',
            'source_blob_id' => is_string($row->source_blob_id ?? null) || is_int($row->source_blob_id ?? null) ? (string) $row->source_blob_id : '',
            'losses' => $losses,
            'board' => $snapshot->content->toArray(),
        ];
    }

    private function markImportFailed(string $importId, ?string $sourceBlobId): void
    {
        $importsTable = $this->schema->table('board_imports');
        $this->database->transaction(function (Connection $db) use ($importsTable, $importId, $sourceBlobId): void {
            $db->table($importsTable)->where('id', $importId)->update([
                'state' => 'failed',
                'updated_at' => BoardClock::nowExpr($db),
            ]);
            if ($sourceBlobId !== null && $sourceBlobId !== '') {
                $this->pins->unpin($sourceBlobId, self::IMPORT_PIN_OWNER, $importId);
            }
        });
    }

    private function stageBytes(string $bytes): StagedObject
    {
        $stream = fopen('php://temp', 'w+b');
        if ($stream === false) {
            throw new BoardProblem('runtime_failed', 503, 'Unable to open temporary staging stream.', retryable: true);
        }
        try {
            $written = fwrite($stream, $bytes);
            if ($written === false || $written !== strlen($bytes)) {
                throw new BoardProblem('runtime_failed', 503, 'Unable to stage VSDX bytes.', retryable: true);
            }
            rewind($stream);

            return $this->contentStore->stage($stream);
        } finally {
            fclose($stream);
        }
    }

    private function loadBoardSnapshot(DriveContext $context, string $nodeId): DocumentSnapshot
    {
        try {
            $snapshot = $this->documents->forContext($context)->content($nodeId);
        } catch (NodeNotFoundException|NotADocumentException|PermissionDeniedException|ProfileRestrictionException) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        if ($snapshot->type !== BoardDocumentType::KEY) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        return $snapshot;
    }

    private function assertNodeAbility(DriveContext $context, string $nodeId, Ability $ability): void
    {
        $actor = $context->actor->authorizable();
        if ($actor === null) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        try {
            $nodes = $this->vaulter->drive($context->drive)->actingAs($actor)->nodes();
            $flags = $nodes->abilities($nodeId)->flags;
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        if (($flags[$ability->value] ?? false) !== true) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }
    }

    private function assertCanComment(DriveContext $context, string $nodeId): void
    {
        $actor = $context->actor->authorizable();
        if ($actor === null) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        try {
            $flags = $this->vaulter->drive($context->drive)->actingAs($actor)->nodes()->abilities($nodeId)->flags;
        } catch (NodeNotFoundException|PermissionDeniedException|ProfileRestrictionException) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }

        $allowed = ($flags[Ability::Comment->value] ?? false) === true
            || ($flags[Ability::Edit->value] ?? false) === true;
        if (!$allowed) {
            throw new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.');
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeComment(stdClass $row): array
    {
        return [
            'id' => is_string($row->id ?? null) || is_int($row->id ?? null) ? (string) $row->id : '',
            'document_id' => is_string($row->document_id ?? null) || is_int($row->document_id ?? null) ? (string) $row->document_id : '',
            'target_type' => is_string($row->target_type ?? null) ? $row->target_type : 'region',
            'target_id' => is_string($row->target_id ?? null) ? $row->target_id : null,
            'anchor_x' => is_numeric($row->anchor_x ?? null) ? (float) $row->anchor_x : 0.0,
            'anchor_y' => is_numeric($row->anchor_y ?? null) ? (float) $row->anchor_y : 0.0,
            'author_type' => is_string($row->author_type ?? null) ? $row->author_type : '',
            'author_id' => is_string($row->author_id ?? null) || is_int($row->author_id ?? null) ? (string) $row->author_id : '',
            'body' => is_string($row->body ?? null) ? $row->body : '',
            'resolved_at' => is_string($row->resolved_at ?? null) ? $row->resolved_at : null,
            'created_at' => is_string($row->created_at ?? null) ? $row->created_at : '',
            'updated_at' => is_string($row->updated_at ?? null) ? $row->updated_at : '',
        ];
    }

    private function intConfig(string $key, int $default): int
    {
        $val = config($key, $default);

        return is_int($val) && $val > 0 ? $val : $default;
    }
}
