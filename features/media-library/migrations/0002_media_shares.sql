CREATE TABLE server_media_share (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    media_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    expires_at BIGINT,
    remote_ref TEXT,
    url TEXT,
    PRIMARY KEY (owner_id, workspace_id, media_id, provider)
);
