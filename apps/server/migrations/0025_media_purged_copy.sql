-- A cropped or resized copy has no blob row of its own, so deleting its row would lose the only pointer to its file.
-- Its key waits here until the collector hands it to the same grace period and use check as an original.
CREATE TABLE server_media_purged_copy (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    PRIMARY KEY (owner_id, workspace_id, sha256)
);
-- A trigger, so every way of deleting a copy's row records its file and the Library ID that used it.
CREATE TRIGGER server_media_purged_copy_record AFTER DELETE ON server_media_record
    WHEN OLD.kind='rendition' AND json_extract(OLD.payload,'$.sha256') IS NOT NULL
    BEGIN
        INSERT OR IGNORE INTO server_media_purged_asset
            VALUES (OLD.owner_id, OLD.workspace_id, json_extract(OLD.payload,'$.sha256'), json_extract(OLD.payload,'$.assetId'));
        INSERT OR IGNORE INTO server_media_purged_copy
            VALUES (OLD.owner_id, OLD.workspace_id, json_extract(OLD.payload,'$.sha256'));
    END;
