CREATE TABLE v_board_commands (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    tenant_id varchar(64) NOT NULL,
    document_id uuid NOT NULL REFERENCES v_documents(id) ON DELETE CASCADE,
    subject_type text NOT NULL CHECK (octet_length(subject_type) BETWEEN 1 AND 120),
    subject_id varchar(64) NOT NULL,
    batch_id text NOT NULL CHECK (octet_length(batch_id) BETWEEN 1 AND 255),
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    generation bigint NOT NULL CHECK (generation >= 0),
    base_position bigint NOT NULL CHECK (base_position >= 0),
    state text NOT NULL CHECK (state IN ('running','committed','rejected','expired')),
    operations_json jsonb,
    receipt_id uuid UNIQUE,
    committed_position bigint CHECK (committed_position >= 0),
    error_code text,
    replay_until timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, subject_type, subject_id, document_id, batch_id)
);
CREATE INDEX v_board_commands_document_fk_idx ON v_board_commands (document_id, generation, committed_position);
CREATE INDEX v_board_commands_expiry_idx ON v_board_commands (replay_until) WHERE state IN ('committed','rejected');
