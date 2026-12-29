-- Reusable text shares the post draft store and its workspace privacy cleanup.
ALTER TABLE server_post_draft ADD COLUMN kind TEXT NOT NULL DEFAULT 'draft' CHECK(kind IN ('draft','copy'));
CREATE INDEX server_saved_copy_recent
  ON server_post_draft(owner_id, workspace_id, updated_at DESC, draft_id DESC) WHERE kind='copy';
