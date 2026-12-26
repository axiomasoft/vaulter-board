<?php

declare(strict_types=1);

use Vaulter\Board\Types\BoardDocumentType;
use Vaulter\Documents\Exceptions\InvalidDocumentContentException;
use Vaulter\Documents\Testing\Contracts\DocumentTypeContractTests;

uses(DocumentTypeContractTests::class);

it('satisfies the Vaulter DocumentType contract and hashes board payloads independently of key order', function (): void {
    $type = app(BoardDocumentType::class);
    $this->assertDocumentTypeContract($type);

    $board = $type->defaultContent()->toArray();
    $board['nodes'][] = [
        'id' => 'n1',
        'kind' => 'rectangle',
        'geometry' => ['x' => 10, 'y' => 20, 'width' => 120, 'height' => 64, 'rotation' => 0],
        'text' => 'Architecture',
        'locked' => false,
        'layerIndex' => 0,
        'groupId' => null,
    ];

    $decoded = $type->codec()->decode($board, 1);
    $reversed = $type->codec()->decode(array_reverse($board, true), 1);

    expect($decoded->contentHash())->toMatch('/^[0-9a-f]{64}$/')
        ->and($reversed->contentHash())->toBe($decoded->contentHash())
        ->and($type->key())->toBe('vaulter/board')
        ->and($type->viewer()->key)->toBe('vaulter/board');
});

it('rejects invalid schema versions and malformed board graphs', function (): void {
    $type = app(BoardDocumentType::class);

    expect(fn () => $type->codec()->decode(['id' => 'brd-1', 'version' => 0, 'nodes' => [], 'edges' => [], 'groups' => []], 2))
        ->toThrow(InvalidDocumentContentException::class)
        ->and(fn () => $type->codec()->decode(['id' => 'bad id!', 'version' => 0, 'nodes' => [], 'edges' => [], 'groups' => []], 1))
        ->toThrow(InvalidDocumentContentException::class);
});
