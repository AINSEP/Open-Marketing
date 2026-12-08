-- Tags are local Lead metadata. The newest event for each (lead, tag) is its state.
CREATE TABLE lead_tag_event (
  owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, lead_id TEXT NOT NULL,
  tag TEXT NOT NULL CHECK(length(tag) BETWEEN 1 AND 64),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  present INTEGER NOT NULL CHECK(present IN (0,1)),
  change_id TEXT NOT NULL, undoes TEXT,
  PRIMARY KEY(owner_id,workspace_id,lead_id,tag,revision),
  UNIQUE(owner_id,workspace_id,lead_id,tag,change_id),
  FOREIGN KEY(owner_id,workspace_id,lead_id) REFERENCES lead(owner_id,workspace_id,lead_id)
);
CREATE INDEX lead_tag_changes ON lead_tag_event(owner_id,workspace_id,change_id);
CREATE INDEX lead_tag_lookup ON lead_tag_event(owner_id,workspace_id,tag,lead_id,revision);
CREATE VIEW lead_tag_membership AS
SELECT e.* FROM lead_tag_event e WHERE NOT EXISTS (
  SELECT 1 FROM lead_tag_event n WHERE n.owner_id=e.owner_id AND n.workspace_id=e.workspace_id
  AND n.lead_id=e.lead_id AND n.tag=e.tag AND n.revision>e.revision
);
CREATE TRIGGER lead_tag_event_no_update BEFORE UPDATE ON lead_tag_event
BEGIN SELECT RAISE(ABORT, 'lead tag ledger is immutable'); END;
CREATE TRIGGER lead_tag_event_no_delete BEFORE DELETE ON lead_tag_event
BEGIN SELECT RAISE(ABORT, 'lead tag ledger is immutable'); END;
