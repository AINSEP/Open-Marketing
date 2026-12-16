-- Saved reports: a chat chart pinned by name, plus an optional ad-data source for refresh.
CREATE TABLE server_saved_report (
  owner_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  payload TEXT NOT NULL CHECK(length(payload) <= 60000),
  updated_at INTEGER NOT NULL CHECK(updated_at >= 0),
  PRIMARY KEY(owner_id, workspace_id, report_id)
);
-- Audience segments store lead rules, never people; members are evaluated on read.
CREATE TABLE server_audience_segment (
  owner_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  segment_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  payload TEXT NOT NULL CHECK(length(payload) <= 8000),
  PRIMARY KEY(owner_id, workspace_id, segment_id)
);
