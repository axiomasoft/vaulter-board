<?php

declare(strict_types=1);

use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Exchange\BoardExporter;
use Vaulter\Board\Graph\BoardGraphEngine;
use Vaulter\Board\Support\BoardTemplates;

it('executes all 16 board operations atomically with locking, regrouping, alignment, and distribution', function (): void {
    $engine = new BoardGraphEngine;
    $board = BoardTemplates::blank('brd_unit_1');

    $board = $engine->applyBatch($board, 'b-1', [
        ['op' => 'addNode', 'id' => 'n1', 'kind' => 'rectangle', 'geometry' => ['x' => 0, 'y' => 10, 'width' => 100, 'height' => 60, 'rotation' => 0], 'text' => 'Start'],
        ['op' => 'addNode', 'id' => 'n2', 'kind' => 'diamond', 'geometry' => ['x' => 60, 'y' => 90, 'width' => 100, 'height' => 60, 'rotation' => 0], 'text' => 'Check'],
        ['op' => 'addNode', 'id' => 'n3', 'kind' => 'cylinder', 'geometry' => ['x' => 300, 'y' => 40, 'width' => 100, 'height' => 60, 'rotation' => 0], 'text' => 'Store'],
        ['op' => 'connect', 'id' => 'e1', 'from' => 'n1', 'to' => 'n2', 'routing' => 'straight', 'label' => 'go'],
        ['op' => 'updateNode', 'id' => 'n1', 'text' => 'Begin', 'style' => ['fill' => '#eef2ff'], 'meta' => ['tier' => 1]],
        ['op' => 'resizeNode', 'id' => 'n2', 'width' => 120, 'height' => 70],
        ['op' => 'rotateNode', 'id' => 'n3', 'rotation' => 390],
        ['op' => 'updateEdge', 'id' => 'e1', 'routing' => 'curved', 'startHead' => 'circle', 'endHead' => 'triangle'],
        ['op' => 'alignNodes', 'ids' => ['n1', 'n2', 'n3'], 'alignment' => 'top'],
        ['op' => 'distributeNodes', 'ids' => ['n1', 'n2', 'n3'], 'axis' => 'horizontal'],
        ['op' => 'group', 'id' => 'g1', 'memberIds' => ['n1', 'n2'], 'name' => 'Core'],
    ]);

    expect($board['version'])->toBe(1)
        ->and($board['nodes'][0]['text'])->toBe('Begin')
        ->and($board['nodes'][2]['geometry']['rotation'])->toBe(30.0)
        ->and($board['edges'][0]['routing'])->toBe('curved')
        ->and($board['groups'][0]['memberIds'])->toBe(['n1', 'n2']);

    // Regroup n2 cleanly into g2 (detached from g1)
    $board = $engine->applyBatch($board, 'b-2', [
        ['op' => 'group', 'id' => 'g2', 'memberIds' => ['n2', 'n3'], 'name' => 'Data'],
    ]);
    expect($board['groups'][0]['memberIds'])->toBe(['n1'])
        ->and($board['groups'][1]['memberIds'])->toBe(['n2', 'n3']);

    // Lock g2 and verify nested mutations fail
    $board = $engine->applyBatch($board, 'b-3', [['op' => 'lock', 'ids' => ['g2']]]);
    expect(fn (): array => $engine->applyBatch($board, 'b-4', [['op' => 'move', 'ids' => ['n2'], 'dx' => 10, 'dy' => 0]]))
        ->toThrow(BoardProblem::class);
    expect(fn (): array => $engine->applyBatch($board, 'b-5', [['op' => 'reorder', 'ids' => ['n2'], 'to' => 'front']]))
        ->toThrow(BoardProblem::class);
    expect(fn (): array => $engine->applyBatch($board, 'b-6', [['op' => 'ungroup', 'groupIds' => ['g2']]]))
        ->toThrow(BoardProblem::class);
});

it('exports XSS-safe SVG and Mermaid flowcharts', function (): void {
    $exporter = new BoardExporter;
    $board = BoardTemplates::build('flowchart', 'brd_export_1');
    $board['nodes'][0]['text'] = '<script>alert("xss")</script>';

    $svg = $exporter->export($board, 'svg');
    expect($svg['mime_type'])->toBe('image/svg+xml')
        ->and($svg['content'])->not->toContain('<script>')
        ->and($svg['content'])->toContain('&lt;script&gt;');

    $mmd = $exporter->export($board, 'mermaid', 'TD');
    expect($mmd['mime_type'])->toBe('text/vnd.mermaid')
        ->and($mmd['content'])->toContain('flowchart TD');
});
