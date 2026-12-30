-- Pending unlink records are removed only after Jini has reconciled the backing file.
CREATE TABLE server_media_blob_gc (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    journaled_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, workspace_id, id)
);
CREATE INDEX server_media_blob_gc_pending ON server_media_blob_gc(owner_id,workspace_id,journaled_at,id);
CREATE INDEX server_media_source_owner ON server_media_record(workspace_id,json_extract(payload,'$.source.sha256')) WHERE kind='media';
CREATE INDEX server_media_storage_owner ON server_media_record(json_extract(payload,'$.storageKey'));
