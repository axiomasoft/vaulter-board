<?php

declare(strict_types=1);

use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Exchange\VsdxArchiveGuard;
use Vaulter\Board\Exchange\VsdxImporter;
use Vaulter\Board\Graph\BoardGraphEngine;
use Vaulter\Board\Tests\Fixtures\VsdxFixtureBuilder;

it('imports VSDX preserving nested groups and reporting unknown shapes and dangling connectors', function (): void {
    $importer = new VsdxImporter(new VsdxArchiveGuard, new BoardGraphEngine);
    $result = $importer->import(VsdxFixtureBuilder::sampleVsdx());

    expect($result['page_count'])->toBe(2)
        ->and($result['board']['nodes'])->toHaveCount(4)
        ->and($result['board']['edges'])->toHaveCount(1)
        ->and($result['board']['groups'])->toHaveCount(1)
        ->and($result['sha256'])->toMatch('/^[0-9a-f]{64}$/');

    $codes = array_column($result['losses'], 'code');
    expect($codes)->toContain('unknown-shape')
        ->and($codes)->toContain('dangling-connector');
});

it('rejects non-VSDX archives, path traversal, and XXE/DTD payloads', function (): void {
    $importer = new VsdxImporter(new VsdxArchiveGuard, new BoardGraphEngine);

    $plainZip = VsdxFixtureBuilder::buildZip(['hello.txt' => 'plain']);
    expect(fn (): array => $importer->import($plainZip))->toThrow(BoardProblem::class);

    $traversalZip = VsdxFixtureBuilder::buildZip(['../evil.xml' => '<root/>']);
    expect(fn (): array => $importer->import($traversalZip))->toThrow(BoardProblem::class);

    $xxeZip = VsdxFixtureBuilder::buildZip([
        '_rels/.rels' => '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><Relationships/>',
    ]);
    expect(fn (): array => $importer->import($xxeZip))->toThrow(BoardProblem::class);
});

it('caps total shapes across pages to prevent page-reference amplification', function (): void {
    $importer = new VsdxImporter(new VsdxArchiveGuard, new BoardGraphEngine);
    $result = $importer->import(VsdxFixtureBuilder::sampleVsdx(), maxTotalShapes: 2);

    expect(count($result['board']['nodes']))->toBeLessThanOrEqual(2)
        ->and(array_column($result['losses'], 'code'))->toContain('shapes-truncated');
});
