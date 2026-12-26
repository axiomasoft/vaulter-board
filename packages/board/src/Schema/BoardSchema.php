<?php

declare(strict_types=1);

namespace Vaulter\Board\Schema;

use InvalidArgumentException;
use LogicException;
use RuntimeException;
use Vaulter\Schema\HostKeyColumns;
use Vaulter\Schema\ModuleSchema;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Schema\ValueObjects\KeyColumnExpectation;

final readonly class BoardSchema implements ModuleSchema
{
    public function __construct(private SchemaHelpers $schema) {}

    public function entities(): array
    {
        return [
            'board_commands',
            'board_projections',
            'board_imports',
            'board_comments',
        ];
    }

    public function keyColumns(): array
    {
        return [
            new KeyColumnExpectation('board_commands', 'tenant_id', 'HK'),
            new KeyColumnExpectation('board_commands', 'subject_id', 'HK'),
            new KeyColumnExpectation('board_commands', 'document_id', 'REF'),
            new KeyColumnExpectation('board_projections', 'tenant_id', 'HK'),
            new KeyColumnExpectation('board_projections', 'document_id', 'REF'),
            new KeyColumnExpectation('board_imports', 'tenant_id', 'HK'),
            new KeyColumnExpectation('board_imports', 'subject_id', 'HK'),
            new KeyColumnExpectation('board_imports', 'document_id', 'REF'),
            new KeyColumnExpectation('board_imports', 'source_blob_id', 'REF'),
            new KeyColumnExpectation('board_comments', 'tenant_id', 'HK'),
            new KeyColumnExpectation('board_comments', 'author_id', 'HK'),
            new KeyColumnExpectation('board_comments', 'document_id', 'REF'),
        ];
    }

    public function create(string $entity): void
    {
        if (!in_array($entity, $this->entities(), true)) {
            throw new InvalidArgumentException('Unknown Board table '.$entity);
        }

        $db = $this->schema->dbConnection();
        $rawSql = file_get_contents(dirname(__DIR__, 2).'/database/sql/'.$entity.'.sql');
        if ($rawSql === false) {
            throw new RuntimeException('Missing Board SQL definition '.$entity);
        }

        $sql = $rawSql;
        $driver = $db->getDriverName();
        if ($driver === 'pgsql') {
            $db->statement("SET LOCAL lock_timeout = '2s'");
            $db->statement("SET LOCAL statement_timeout = '15s'");
            foreach ([
                'document_id' => 'documents',
                'source_blob_id' => 'blobs',
            ] as $field => $owner) {
                if (str_contains($sql, $field.' uuid')) {
                    /** @var object{type?: mixed}|null $column */
                    $column = $db->selectOne(
                        'SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = to_regclass(?) AND attname = ?',
                        [$this->schema->table($owner), 'id'],
                    );
                    $type = $column !== null && isset($column->type) && is_string($column->type) ? $column->type : '';
                    if (preg_match('/^(?:uuid|bigint|character(?: varying)?\(\d+\))$/D', $type) !== 1) {
                        throw new LogicException('Unsupported Vaulter owner key type '.$type);
                    }
                    $sql = str_replace($field.' uuid', $field.' '.$type, $sql);
                }
            }
            $hostKeyType = HostKeyColumns::sqlType('pgsql');
            foreach (['tenant_id', 'subject_id', 'author_id'] as $hostField) {
                $sql = str_replace($hostField.' varchar(64)', $hostField.' '.$hostKeyType, $sql);
            }
        } elseif ($driver === 'sqlite') {
            $sql = str_replace(
                [
                    ' DEFAULT uuidv7()',
                    'DEFAULT now()',
                    'octet_length(',
                    "fingerprint ~ '^[0-9a-f]{64}$'",
                    "source_sha256 ~ '^[0-9a-f]{64}$'",
                ],
                [
                    '',
                    'DEFAULT CURRENT_TIMESTAMP',
                    'length(',
                    "length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'",
                    "length(source_sha256) = 64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'",
                ],
                $sql,
            );
        } else {
            throw new LogicException('Board requires PostgreSQL or SQLite.');
        }

        $replaced = preg_replace_callback('/\bv_(\w+)/', fn (array $match): string => $this->schema->table($match[1]), $sql);
        $sql = is_string($replaced) ? $replaced : $sql;

        foreach (array_filter(array_map(trim(...), explode(';', $sql)), static fn (string $statement): bool => $statement !== '') as $statement) {
            $db->statement($statement);
        }
    }

    public function drop(string $entity): void
    {
        $this->schema->schemaConnection()->dropIfExists($this->schema->table($entity));
    }
}
