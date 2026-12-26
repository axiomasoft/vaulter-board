CREATE TABLE v_board_comments (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    tenant_id varchar(64) NOT NULL,
    document_id uuid NOT NULL REFERENCES v_documents(id) ON DELETE CASCADE,
    target_type text NOT NULL CHECK (target_type IN ('node','edge','group','region')),
    target_id text,
    anchor_x double precision NOT NULL DEFAULT 0,
    anchor_y double precision NOT NULL DEFAULT 0,
    author_type text NOT NULL CHECK (octet_length(author_type) BETWEEN 1 AND 120),
    author_id varchar(64) NOT NULL,
    body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 10000),
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX v_board_comments_document_fk_idx ON v_board_comments (document_id, created_at);
CREATE INDEX v_board_comments_tenant_doc_resolved_idx ON v_board_comments (tenant_id, document_id, resolved_at);
