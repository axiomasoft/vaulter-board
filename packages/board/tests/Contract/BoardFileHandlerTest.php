<?php

declare(strict_types=1);

use Vaulter\Board\Handlers\BoardFileHandler;
use Vaulter\Board\Http\BoardRouteLabelSource;
use Vaulter\Contracts\Routing\RouteLabelSource;
use Vaulter\Drive\Contracts\Handlers\FileHandlerRegistry;
use Vaulter\Drive\Enums\Handlers\Capability;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Kernel;

it('resolves BoardFileHandler for .vboard and .vsdx via FileHandlerRegistry', function (): void {
    $registry = app(FileHandlerRegistry::class);

    $vboard = FileDescriptor::make(
        nodeId: 'n-1',
        filename: 'roadmap.vboard',
        detectedMime: BoardFileHandler::MIME_BOARD,
    );
    $vboardHandler = $registry->resolve($vboard, Capability::Edit);
    expect($vboardHandler->key())->toBe(BoardFileHandler::KEY)
        ->and($vboardHandler->capabilities($vboard)->editable)->toBeTrue()
        ->and($vboardHandler->viewer($vboard)->key)->toBe('vaulter/board')
        ->and($vboardHandler->viewer($vboard)->props['read_only_original'])->toBeFalse();

    $vsdx = FileDescriptor::make(
        nodeId: 'n-2',
        filename: 'legacy.vsdx',
        detectedMime: BoardFileHandler::MIME_VSDX,
    );
    $vsdxHandler = $registry->resolve($vsdx, Capability::Preview);
    expect($vsdxHandler->key())->toBe(BoardFileHandler::KEY)
        ->and($vsdxHandler->capabilities($vsdx)->editable)->toBeFalse()
        ->and($vsdxHandler->capabilities($vsdx)->previewable)->toBeTrue()
        ->and($vsdxHandler->capabilities($vsdx)->downloadable)->toBeTrue()
        ->and($vsdxHandler->viewer($vsdx)->props['read_only_original'])->toBeTrue();
});

it('registers BoardRouteLabelSource into the Vaulter RouteLabelSource slot', function (): void {
    $sources = app(Kernel::class)->extensions()->resolve(RouteLabelSource::class);
    $matched = array_values(array_filter(
        $sources,
        static fn (object $source): bool => $source instanceof BoardRouteLabelSource,
    ));

    expect($matched)->toHaveCount(1)
        ->and($matched[0]->operations())->toHaveKey('vaulter.board.v1.batches.commit');
});
