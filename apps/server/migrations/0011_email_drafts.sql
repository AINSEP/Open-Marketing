-- Workspace-local email content. A review timestamp is not an outbox job or authorization.
CREATE TABLE server_email_draft (
  owner_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  payload TEXT NOT NULL CHECK(length(payload) <= 32000),
  PRIMARY KEY(owner_id, workspace_id, draft_id)
);
