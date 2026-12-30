-- Pending unlink records are removed only after Jini has reconciled the backing file.
-- The IDs that have named each stored file. The collector keeps the bytes while any of them is still in use.
CREATE TABLE server_media_purged_asset (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    PRIMARY KEY (owner_id, workspace_id, sha256, asset_id)
);
-- A trigger, so every way of deleting a media row records its ID.
CREATE TRIGGER server_media_purged_asset_record AFTER DELETE ON server_media_record
    WHEN OLD.kind='media' AND json_extract(OLD.payload,'$.source.sha256') IS NOT NULL
    BEGIN INSERT OR IGNORE INTO server_media_purged_asset
        VALUES (OLD.owner_id, OLD.workspace_id, json_extract(OLD.payload,'$.source.sha256'), OLD.record_key); END;
-- Files stored before this version may have had other IDs deleted without a record. The empty ID marks
-- them as unknown, so their bytes are never removed.
INSERT INTO server_media_purged_asset
    SELECT owner_id, workspace_id, record_key, '' FROM server_media_record WHERE kind='blob';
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
