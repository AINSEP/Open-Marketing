-- Product intent only. The jobs table remains the sole queue, waiter and lease owner.
CREATE TABLE server_organic_schedule (
  owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, schedule_id TEXT NOT NULL,
  job_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  state TEXT NOT NULL CHECK(state IN ('scheduled','cancelled','awaiting_approval','review_unavailable')),
  payload TEXT NOT NULL CHECK(length(payload)<=32000),
  PRIMARY KEY(owner_id,workspace_id,schedule_id)
);
