-- Registered global v46. One row per erasure: when the person's details also leave free text (chats, drafts,
-- saved reports, activity records), and how far that has got. Names are keyed digests, never the words.
CREATE TABLE server_text_erasure (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    names TEXT NOT NULL,
    due_at BIGINT NOT NULL,
    area INTEGER NOT NULL DEFAULT 0,
    position BIGINT NOT NULL DEFAULT 0,
    finished_at BIGINT,
    PRIMARY KEY (owner_id, workspace_id, request_id)
);
