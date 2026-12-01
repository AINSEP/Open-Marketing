-- Jini 0.7.4 includes pinned_at in ordinary transcript reads.
ALTER TABLE ai_chats ADD COLUMN pinned_at BIGINT;
CREATE INDEX idx_ai_chats_owner_cleanup
  ON ai_chats(scope_id, owner_kind, owner_id, pinned_at, updated_at);
