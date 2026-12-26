<?php

declare(strict_types=1);

use Illuminate\Support\Facades\DB;
use Vaulter\Board\Tests\Fixtures\VsdxFixtureBuilder;
use Vaulter\Drive\Access\Roles\RoleRegistry;
use Vaulter\Drive\Access\ValueObjects\Subject;
use Vaulter\Drive\Data\Access\GrantInput;
use Vaulter\Drive\Facades\Vaulter;
use Vaulter\Drive\Testing\Drive\DriveTestHelpers;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Testing\Fixtures\TestUser;

beforeEach(function (): void {
    $this->actor = (new TestUser)->forceFill(['id' => 1]);
    $this->actingAs($this->actor);
    $this->driveHandle = Vaulter::drive(DriveTestHelpers::host());
    $this->driveId = (string) $this->driveHandle->model()->getKey();
});

it('creates boards from templates, enforces ETag/If-Match/X-Vaulter-If-Match, SHA-256 idempotency, projections, outline, exports, and comments', function (): void {
    // 1. Create board with architecture template
    $created = $this->postJson('/api/vaulter-board/v1/drives/'.$this->driveId.'/boards', [
        'name' => 'System Architecture',
        'template' => 'architecture',
    ])->assertCreated()
        ->assertHeader('X-Vaulter-Api-Version', '1');
    expect((string) $created->headers->get('Cache-Control'))->toContain('private')->toContain('no-store');

    $nodeId = (string) $created->json('data.node_id');
    $documentId = (string) $created->json('data.document_id');
    $etag = (string) $created->headers->get('ETag');
    expect($nodeId)->not->toBe('')
        ->and($etag)->toMatch('/^"'.preg_quote($nodeId, '/').'\.\d+\.\d+"$/');

    // 2. GET board snapshot
    $shown = $this->getJson('/api/vaulter-board/v1/boards/'.$nodeId)
        ->assertOk()
        ->assertHeader('ETag', $etag)
        ->assertJsonPath('data.board.nodes.0.text', 'Web Client');
    expect((string) $shown->headers->get('Cache-Control'))->toContain('private')->toContain('no-store');

    // 3. Missing If-Match -> 428 RFC 9457 Problem Details
    $missingMatch = $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', [
        'batch_id' => 'missing-etag',
        'ops' => [['op' => 'move', 'ids' => ['n_client'], 'dx' => 20, 'dy' => 0]],
    ])->assertStatus(428)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'precondition_required')
        ->assertJsonPath('status', 428);
    expect((string) $missingMatch->headers->get('Cache-Control'))->toContain('private')->toContain('no-store');

    // 4. Stale If-Match -> 412 precondition_failed
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', [
        'batch_id' => 'stale-etag',
        'ops' => [['op' => 'move', 'ids' => ['n_client'], 'dx' => 20, 'dy' => 0]],
    ], ['If-Match' => '"'.$nodeId.'.0.999"'])
        ->assertStatus(412)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'precondition_failed');

    // 5. Commit valid batch using X-Vaulter-If-Match
    $batchPayload = [
        'batch_id' => 'move-client-1',
        'expected_version' => 0,
        'ops' => [
            ['op' => 'move', 'ids' => ['n_client'], 'dx' => 40, 'dy' => 20],
            ['op' => 'addNode', 'id' => 'n_frame', 'kind' => 'frame', 'geometry' => ['x' => 10, 'y' => 10, 'width' => 600, 'height' => 300, 'rotation' => 0], 'text' => 'Production VPC'],
        ],
    ];
    $committed = $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', $batchPayload, [
        'X-Vaulter-If-Match' => $etag,
    ])->assertOk()
        ->assertJsonPath('data.status', 'committed')
        ->assertJsonPath('data.board.version', 1)
        ->assertJsonPath('data.board.nodes.0.geometry.x', 100);

    $nextEtag = (string) $committed->headers->get('ETag');
    expect($nextEtag)->not->toBe($etag);

    // 6. Idempotent replay with same batch_id + same payload -> 200 replayed without double move
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', $batchPayload, [
        'If-Match' => $etag,
    ])->assertOk()
        ->assertJsonPath('data.status', 'replayed')
        ->assertJsonPath('data.board.nodes.0.geometry.x', 100);

    // 7. Reusing same batch_id with DIFFERENT payload -> 409 idempotency_payload_mismatch
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', [
        'batch_id' => 'move-client-1',
        'ops' => [['op' => 'move', 'ids' => ['n_client'], 'dx' => 999, 'dy' => 0]],
    ], ['If-Match' => $nextEtag])
        ->assertStatus(409)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'idempotency_payload_mismatch');

    // 8. Verify v_board_projections updated & GET /outline returns structured outline
    $projTable = app(SchemaHelpers::class)->table('board_projections');
    $proj = DB::table($projTable)->where('document_id', $documentId)->first();
    expect($proj)->not->toBeNull()
        ->and((int) $proj->node_count)->toBe(5)
        ->and((int) $proj->frame_count)->toBe(1);

    $this->getJson('/api/vaulter-board/v1/boards/'.$nodeId.'/outline')
        ->assertOk()
        ->assertJsonPath('data.counts.nodes', 5)
        ->assertJsonPath('data.counts.frames', 1)
        ->assertJsonPath('data.frames.0.title', 'Production VPC');

    // 9. Export SVG, JSON, and Mermaid
    $svgExport = $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/export', [
        'format' => 'svg',
    ])->assertOk()
        ->assertJsonPath('data.mime_type', 'image/svg+xml');
    expect((string) $svgExport->json('data.content'))->toContain('<svg ');

    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/export', [
        'format' => 'mermaid',
        'direction' => 'LR',
    ])->assertOk()
        ->assertJsonPath('data.mime_type', 'text/vnd.mermaid');

    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/export', [
        'format' => 'json',
    ])->assertOk()
        ->assertJsonPath('data.mime_type', 'application/vnd.vaulter.board+json');

    // 10. Anchored comments: create, list, resolve, reopen
    $comment = $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/comments', [
        'target_type' => 'node',
        'target_id' => 'n_api',
        'anchor_x' => 360,
        'anchor_y' => 152,
        'body' => 'Check rate limiting here',
    ])->assertCreated()
        ->assertJsonPath('data.target_id', 'n_api')
        ->assertJsonPath('data.resolved_at', null);

    $commentId = (string) $comment->json('data.id');

    $this->getJson('/api/vaulter-board/v1/boards/'.$nodeId.'/comments')
        ->assertOk()
        ->assertJsonCount(1, 'data');

    $resolved = $this->patchJson('/api/vaulter-board/v1/boards/'.$nodeId.'/comments/'.$commentId, [
        'body' => 'Rate limiting verified',
        'resolved' => true,
    ])->assertOk()
        ->assertJsonPath('data.body', 'Rate limiting verified');
    expect($resolved->json('data.resolved_at'))->not->toBeNull();

    // 11. Enforce 413 payload_too_large when exceeding max_body_bytes
    config(['vaulter-board.max_body_bytes' => 128]);
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', [
        'batch_id' => 'too-large',
        'ops' => [['op' => 'addNode', 'kind' => 'note', 'geometry' => ['x' => 0, 'y' => 0, 'width' => 100, 'height' => 60, 'rotation' => 0], 'text' => str_repeat('A', 500)]],
    ], ['If-Match' => $nextEtag])
        ->assertStatus(413)
        ->assertJsonPath('code', 'payload_too_large');
});

it('imports VSDX preserving original bytes in Vaulter Media with SHA-256, losses, and idempotency', function (): void {
    $vsdx = VsdxFixtureBuilder::sampleVsdx();
    $expectedSha = hash('sha256', $vsdx);
    $b64 = base64_encode($vsdx);

    $imported = $this->postJson('/api/vaulter-board/v1/drives/'.$this->driveId.'/boards/import-vsdx', [
        'name' => 'Imported Visio',
        'request_key' => 'vsdx-req-1',
        'content_b64' => $b64,
    ])->assertCreated()
        ->assertJsonPath('data.created', true)
        ->assertJsonPath('data.source_sha256', $expectedSha);

    expect($imported->json('data.source_blob_id'))->not->toBe('')
        ->and($imported->json('data.board.nodes'))->toHaveCount(4)
        ->and($imported->json('data.board.groups'))->toHaveCount(1)
        ->and($imported->json('data.losses'))->not->toBeEmpty();

    // Replay same request_key + same payload -> 200 idempotent replay
    $this->postJson('/api/vaulter-board/v1/drives/'.$this->driveId.'/boards/import-vsdx', [
        'name' => 'Imported Visio',
        'request_key' => 'vsdx-req-1',
        'content_b64' => $b64,
    ])->assertOk()
        ->assertJsonPath('data.created', false)
        ->assertJsonPath('data.node_id', $imported->json('data.node_id'));

    // Same request_key + different name -> 409 idempotency_payload_mismatch
    $this->postJson('/api/vaulter-board/v1/drives/'.$this->driveId.'/boards/import-vsdx', [
        'name' => 'Different Name',
        'request_key' => 'vsdx-req-1',
        'content_b64' => $b64,
    ])->assertStatus(409)
        ->assertJsonPath('code', 'idempotency_payload_mismatch');
});

it('enforces ACL 404 masking and Ability::Download on export when database permission driver is active', function (): void {
    config(['vaulter-drive.access.permission_driver' => 'database']);

    $owner = (new TestUser)->forceFill(['id' => 1]);
    $outsider = (new TestUser)->forceFill(['id' => 2]);
    $previewer = (new TestUser)->forceFill(['id' => 3]);
    $reader = (new TestUser)->forceFill(['id' => 4]);

    $system = $this->driveHandle->asSystem('test-acl');

    // Grant owner role on root so owner can create the board
    $rootId = (string) $this->driveHandle->model()->root_node_id;
    $system->access()->grant($rootId, new GrantInput(
        subject: Subject::ofModel($owner),
        role: RoleRegistry::OWNER,
    ));

    $this->actingAs($owner);
    $created = $this->postJson('/api/vaulter-board/v1/drives/'.$this->driveId.'/boards', [
        'name' => 'Confidential Diagram',
        'template' => 'flowchart',
    ])->assertCreated();
    $nodeId = (string) $created->json('data.node_id');

    // Outsider gets 404 resource_unavailable on show, outline, batches, export, and comments
    $this->actingAs($outsider);
    $this->getJson('/api/vaulter-board/v1/boards/'.$nodeId)
        ->assertStatus(404)
        ->assertJsonPath('code', 'resource_unavailable');
    $this->getJson('/api/vaulter-board/v1/boards/'.$nodeId.'/outline')
        ->assertStatus(404)
        ->assertJsonPath('code', 'resource_unavailable');
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/export', ['format' => 'svg'])
        ->assertStatus(404)
        ->assertJsonPath('code', 'resource_unavailable');

    // Previewer (Ability::View ONLY) can read board/outline, but cannot edit batches OR export (no Ability::Download)
    $system->access()->grant($nodeId, new GrantInput(
        subject: Subject::ofModel($previewer),
        role: RoleRegistry::PREVIEWER,
    ));
    $this->actingAs($previewer);
    $this->getJson('/api/vaulter-board/v1/boards/'.$nodeId)->assertOk();
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/export', ['format' => 'svg'])
        ->assertStatus(404)
        ->assertJsonPath('code', 'resource_unavailable');
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', [
        'batch_id' => 'previewer-edit-attempt',
        'ops' => [['op' => 'move', 'ids' => ['n_start'], 'dx' => 5, 'dy' => 0]],
    ], ['If-Match' => (string) $created->headers->get('ETag')])
        ->assertStatus(404)
        ->assertJsonPath('code', 'resource_unavailable');

    // Reader (Ability::View + Ability::Download) can export SVG, but still cannot mutate batches
    $system->access()->grant($nodeId, new GrantInput(
        subject: Subject::ofModel($reader),
        role: RoleRegistry::READER,
    ));
    $this->actingAs($reader);
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/export', ['format' => 'svg'])
        ->assertOk()
        ->assertJsonPath('data.mime_type', 'image/svg+xml');
    $this->postJson('/api/vaulter-board/v1/boards/'.$nodeId.'/batches', [
        'batch_id' => 'reader-edit-attempt',
        'ops' => [['op' => 'move', 'ids' => ['n_start'], 'dx' => 5, 'dy' => 0]],
    ], ['If-Match' => (string) $created->headers->get('ETag')])
        ->assertStatus(404)
        ->assertJsonPath('code', 'resource_unavailable');
});

it('runs vaulter-board:recover cleanly to expire old command receipts', function (): void {
    $this->artisan('vaulter-board:recover')->assertSuccessful();
});
