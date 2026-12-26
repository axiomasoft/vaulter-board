<?php

declare(strict_types=1);

namespace Vaulter\Board\Support;

use JsonException;
use stdClass;
use Vaulter\Board\Data\BoardProblem;

final class BoardCanonicalJson
{
    public static function encode(mixed $value): string
    {
        return match (true) {
            $value === null => 'null',
            $value === true => 'true',
            $value === false => 'false',
            is_int($value) => (string) $value,
            is_float($value) => self::encodeFloat($value),
            is_string($value) => self::encodeString($value),
            is_array($value) => self::encodeArray($value),
            $value instanceof stdClass => self::encodeObject(get_object_vars($value)),
            default => throw new BoardProblem('invalid_payload', 422, 'Unsupported value for canonical JSON encoding.'),
        };
    }

    public static function sha256(mixed $value): string
    {
        return hash('sha256', self::encode($value));
    }

    /**
     * @return array<string, mixed>
     */
    public static function decodeObject(string $raw): array
    {
        if (!mb_check_encoding($raw, 'UTF-8')) {
            throw new BoardProblem('invalid_payload', 422, 'Request body is not valid UTF-8.');
        }

        try {
            $decoded = json_decode($raw, true, 128, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new BoardProblem('invalid_payload', 422, 'Request body is not valid JSON.');
        }

        if (!is_array($decoded) || (array_is_list($decoded) && $decoded !== [])) {
            throw new BoardProblem('invalid_payload', 422, 'Request body must be a JSON object.');
        }

        /** @var array<string, mixed> $result */
        $result = [];
        foreach ($decoded as $key => $val) {
            $result[(string) $key] = $val;
        }

        return $result;
    }

    private static function encodeString(string $value): string
    {
        try {
            return json_encode(
                $value,
                JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_LINE_TERMINATORS | JSON_THROW_ON_ERROR,
            );
        } catch (JsonException) {
            throw new BoardProblem('invalid_payload', 422, 'String could not be encoded as UTF-8 JSON.');
        }
    }

    private static function encodeFloat(float $value): string
    {
        if (!is_finite($value)) {
            throw new BoardProblem('invalid_payload', 422, 'Non-finite floating-point value is not permitted.');
        }
        if ($value === 0.0) {
            return '0';
        }

        return (string) json_encode($value);
    }

    /**
     * @param array<int|string, mixed> $value
     */
    private static function encodeArray(array $value): string
    {
        if (array_is_list($value)) {
            return '['.implode(',', array_map(self::encode(...), $value)).']';
        }

        return self::encodeObject($value);
    }

    /**
     * @param array<int|string, mixed> $members
     */
    private static function encodeObject(array $members): string
    {
        $keys = array_map(strval(...), array_keys($members));
        usort(
            $keys,
            static fn (string $a, string $b): int => strcmp(
                mb_convert_encoding($a, 'UTF-16BE', 'UTF-8'),
                mb_convert_encoding($b, 'UTF-16BE', 'UTF-8'),
            ),
        );

        $parts = [];
        foreach ($keys as $key) {
            $parts[] = self::encodeString($key).':'.self::encode($members[$key]);
        }

        return '{'.implode(',', $parts).'}';
    }
}
