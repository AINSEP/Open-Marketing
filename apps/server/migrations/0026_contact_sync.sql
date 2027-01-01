-- Retain one baseline per linked contact for conflict detection and one checkpoint per
-- workspace, plugin, connection and account. No addresses or permission grants here.
CREATE TABLE server_contact_sync_map (
    binding TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    baseline TEXT NOT NULL,
    PRIMARY KEY (binding, subject_id),
    UNIQUE (binding, remote_id)
);
CREATE TABLE server_contact_sync_cursor (
    binding TEXT PRIMARY KEY,
    phase TEXT NOT NULL CHECK (phase IN ('remote','local')),
    position TEXT,
    revision INTEGER NOT NULL
);
