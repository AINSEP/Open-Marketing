-- Local drafts only. Nothing reads this table to publish; scheduling copies the content.
CREATE TABLE server_post_draft (
  owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0), updated_at BIGINT NOT NULL,
  schedule_id TEXT, payload TEXT NOT NULL CHECK(length(payload)<=64000),
  PRIMARY KEY(owner_id,workspace_id,draft_id)
);
