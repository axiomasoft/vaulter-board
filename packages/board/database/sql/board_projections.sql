CREATE TABLE v_board_projections (
    document_id uuid PRIMARY KEY REFERENCES v_documents(id) ON DELETE CASCADE,
    tenant_id varchar(64) NOT NULL,
    generation bigint NOT NULL CHECK (generation >= 0),
    position bigint NOT NULL CHECK (position >= 0),
    node_count integer NOT NULL DEFAULT 0 CHECK (node_count >= 0),
    edge_count integer NOT NULL DEFAULT 0 CHECK (edge_count >= 0),
    group_count integer NOT NULL DEFAULT 0 CHECK (group_count >= 0),
    frame_count integer NOT NULL DEFAULT 0 CHECK (frame_count >= 0),
    search_text text NOT NULL DEFAULT '',
    outline_json jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX v_board_projections_tenant_idx ON v_board_projections (tenant_id, updated_at DESC);
