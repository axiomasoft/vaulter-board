<?php

declare(strict_types=1);

namespace Vaulter\Board\Content;

use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Graph\BoardGraphEngine;
use Vaulter\Board\Support\BoardTemplates;
use Vaulter\Documents\Contracts\DocumentCodec;
use Vaulter\Documents\Contracts\DocumentContent;
use Vaulter\Documents\Exceptions\InvalidDocumentContentException;

final readonly class BoardCodec implements DocumentCodec
{
    public const int SCHEMA_VERSION = 1;

    public function __construct(private BoardGraphEngine $engine) {}

    public static function blank(): BoardContent
    {
        return new BoardContent(BoardTemplates::blank());
    }

    /**
     * @param array<string, mixed> $raw
     */
    public function decode(array $raw, int $schemaVersion): DocumentContent
    {
        if ($schemaVersion !== self::SCHEMA_VERSION) {
            throw new InvalidDocumentContentException('Unsupported board schema version '.$schemaVersion.'.');
        }

        try {
            $normalized = $this->engine->validateAndNormalize($raw);
        } catch (BoardProblem $problem) {
            throw new InvalidDocumentContentException($problem->detail, previous: $problem);
        }

        $content = new BoardContent($normalized);
        $maxBytes = $this->maxSizeBytes();
        if ($content->sizeInBytes() > $maxBytes) {
            throw new InvalidDocumentContentException('Board document exceeds maximum size limit.');
        }

        return $content;
    }

    public function maxSizeBytes(): int
    {
        $configured = function_exists('app') && app()->bound('config')
            ? config('vaulter-board.max_snapshot_bytes', 16 * 1024 * 1024)
            : 16 * 1024 * 1024;

        return is_int($configured) && $configured > 0 ? $configured : 16 * 1024 * 1024;
    }
}
