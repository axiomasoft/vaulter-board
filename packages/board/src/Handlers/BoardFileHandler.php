<?php

declare(strict_types=1);

namespace Vaulter\Board\Handlers;

use Packman\Attributes\Api;
use Vaulter\Drive\Contracts\Handlers\FileHandler;
use Vaulter\Drive\ValueObjects\Handlers\ContentCapabilities;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Drive\ValueObjects\Handlers\ViewerDescriptor;

#[Api(since: '1.0')]
final readonly class BoardFileHandler implements FileHandler
{
    public const string KEY = 'vaulter/board';

    public const string MIME_BOARD = 'application/vnd.vaulter.board+json';

    public const string MIME_VSDX = 'application/vnd.ms-visio.drawing';

    public const int PRIORITY = 100;

    public function key(): string
    {
        return self::KEY;
    }

    /**
     * @return list<string>
     */
    public function mimeTypes(): array
    {
        return [
            self::MIME_BOARD,
            self::MIME_VSDX,
        ];
    }

    /**
     * @return list<string>
     */
    public function extensions(): array
    {
        return ['vboard', 'vsdx'];
    }

    public function priority(): int
    {
        return self::PRIORITY;
    }

    public function capabilities(FileDescriptor $file): ContentCapabilities
    {
        $isVsdx = $this->isVisioDrawing($file);

        return new ContentCapabilities(
            editable: !$isVsdx,
            previewable: true,
            downloadable: true,
            thumbnailable: false,
            collaborative: !$isVsdx,
        );
    }

    public function viewer(FileDescriptor $file): ViewerDescriptor
    {
        $isVsdx = $this->isVisioDrawing($file);

        return new ViewerDescriptor(
            key: self::KEY,
            props: [
                'fallback_viewer' => 'vaulter/board-static',
                'read_only_original' => $isVsdx,
                'source_format' => $isVsdx ? 'vsdx' : 'vboard',
            ],
        );
    }

    private function isVisioDrawing(FileDescriptor $file): bool
    {
        $mime = $file->canonicalMime();
        if ($mime === self::MIME_VSDX) {
            return true;
        }

        return $mime === null && $file->normalizedExtension() === 'vsdx';
    }
}
