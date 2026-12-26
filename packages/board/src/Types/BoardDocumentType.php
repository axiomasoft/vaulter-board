<?php

declare(strict_types=1);

namespace Vaulter\Board\Types;

use Packman\Attributes\Api;
use Vaulter\Board\Content\BoardCodec;
use Vaulter\Documents\Contracts\DocumentCodec;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Documents\Contracts\DocumentType;
use Vaulter\Documents\Contracts\RequiresCommandWrite;
use Vaulter\Documents\Data\Types\DocumentFeatures;
use Vaulter\Documents\Data\Types\DocumentViewer;

#[Api(since: '1.0')]
final readonly class BoardDocumentType implements DocumentType, RequiresCommandWrite
{
    public const string KEY = 'vaulter/board';

    public const string VIEWER_KEY = 'vaulter/board';

    public function __construct(private BoardCodec $boardCodec) {}

    public function key(): string
    {
        return self::KEY;
    }

    public function label(): string
    {
        return 'Board';
    }

    public function schemaVersion(): int
    {
        return BoardCodec::SCHEMA_VERSION;
    }

    public function codec(): DocumentCodec
    {
        return $this->boardCodec;
    }

    public function defaultContent(): DocumentContent
    {
        return BoardCodec::blank();
    }

    public function viewer(): DocumentViewer
    {
        return new DocumentViewer(key: self::VIEWER_KEY);
    }

    public function features(): DocumentFeatures
    {
        return new DocumentFeatures(
            editable: true,
            previewable: true,
            thumbnailable: false,
            downloadable: true,
        );
    }
}
