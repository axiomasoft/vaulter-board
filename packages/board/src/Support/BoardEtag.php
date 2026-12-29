<?php

declare(strict_types=1);

namespace Vaulter\Board\Support;

final class BoardEtag
{
    public static function format(string $nodeId, int $generation, int $position): string
    {
        return '"'.$nodeId.'.'.$generation.'.'.$position.'"';
    }

    /**
     * @return array{generation: int, position: int}|null
     */
    public static function parse(?string $etag, string $nodeId): ?array
    {
        if ($etag === null) {
            return null;
        }
        $trimmed = trim($etag);
        if ($trimmed === '') {
            return null;
        }

        $pattern = '/^"'.preg_quote($nodeId, '/').'\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"$/D';
        if (preg_match($pattern, $trimmed, $matches) !== 1) {
            return null;
        }

        return [
            'generation' => (int) $matches[1],
            'position' => (int) $matches[2],
        ];
    }
}
