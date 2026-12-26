<?php

declare(strict_types=1);

namespace Vaulter\Board\Data;

use RuntimeException;

final class BoardProblem extends RuntimeException
{
    /**
     * @param array<string, mixed> $meta
     */
    public function __construct(
        public readonly string $problemCode,
        public readonly int $status,
        public readonly string $detail,
        public readonly bool $retryable = false,
        public readonly array $meta = [],
    ) {
        parent::__construct($detail);
    }
}
