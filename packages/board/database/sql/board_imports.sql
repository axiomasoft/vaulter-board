CREATE TABLE v_board_imports (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    tenant_id varchar(64) NOT NULL,
    document_id uuid REFERENCES v_documents(id) ON DELETE CASCADE,
    source_format text NOT NULL CHECK (source_format IN ('vsdx','mermaid','svg','json')),
    source_blob_id uuid NOT NULL REFERENCES v_blobs(id) ON DELETE RESTRICT,
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    loss_report_json jsonb NOT NULL,
    state text NOT NULL CHECK (state IN ('processing','succeeded','failed')),
    subject_type text NOT NULL CHECK (octet_length(subject_type) BETWEEN 1 AND 120),
    subject_id varchar(64) NOT NULL,
    request_key text NOT NULL CHECK (octet_length(request_key) BETWEEN 1 AND 255),
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, subject_type, subject_id, request_key)
);
CREATE INDEX v_board_imports_document_fk_idx ON v_board_imports (document_id);
CREATE INDEX v_board_imports_source_blob_fk_idx ON v_board_imports (source_blob_id);
CREATE INDEX v_board_imports_tenant_state_idx ON v_board_imports (tenant_id, state, updated_at);
