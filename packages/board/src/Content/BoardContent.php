<?php

declare(strict_types=1);

namespace Vaulter\Board\Content;

use Vaulter\Board\Support\BoardCanonicalJson;
use Vaulter\Documents\Contracts\DocumentContent;

final readonly class BoardContent implements DocumentContent
{
    private string $bytes;

    private string $hash;

    /**
     * @param array<string, mixed> $board
     */
    public function __construct(private array $board)
    {
        $this->bytes = BoardCanonicalJson::encode($board);
        $this->hash = hash('sha256', $this->bytes);
    }

    /**
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return $this->board;
    }

    public function contentHash(): string
    {
        return $this->hash;
    }

    public function sizeInBytes(): int
    {
        return strlen($this->bytes);
    }
}
