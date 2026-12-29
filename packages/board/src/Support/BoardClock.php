<?php

declare(strict_types=1);

namespace Vaulter\Board\Support;

use Illuminate\Contracts\Database\Query\Expression;
use Illuminate\Database\Connection;
use stdClass;

final class BoardClock
{
    /** @return literal-string */
    public static function nowLiteral(Connection $db): string
    {
        return $db->getDriverName() === 'pgsql'
            ? 'clock_timestamp()'
            : "strftime('%Y-%m-%d %H:%M:%f', 'now')";
    }

    public static function nowExpr(Connection $db): Expression
    {
        return $db->raw(self::nowLiteral($db));
    }

    public static function nowTimestamp(Connection $db): string
    {
        return self::offsetTimestamp($db, 0);
    }

    public static function offsetTimestamp(Connection $db, int $seconds): string
    {
        if ($db->getDriverName() === 'pgsql') {
            $row = $db->selectOne('SELECT (clock_timestamp() + make_interval(secs => ?))::text AS ts', [$seconds]);
        } else {
            $modifier = ($seconds >= 0 ? '+' : '').$seconds.' seconds';
            $row = $db->selectOne("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', ?) AS ts", [$modifier]);
        }

        if ($row instanceof stdClass && is_string($row->ts ?? null) && $row->ts !== '') {
            return $row->ts;
        }

        return gmdate('Y-m-d H:i:s', time() + $seconds);
    }
}
