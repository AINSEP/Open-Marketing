-- Sandbox metrics are refilled by the next scheduled sync.
CREATE TABLE measure_metrics_partition (
  scope_key TEXT NOT NULL, plugin_id TEXT NOT NULL, account_id TEXT NOT NULL,
  grain TEXT NOT NULL, day TEXT NOT NULL, sync_id TEXT NOT NULL,
  previous_sync_id TEXT, connection_id TEXT NOT NULL,
  retrieved_at INTEGER NOT NULL, complete INTEGER NOT NULL, batch_json TEXT NOT NULL,
  PRIMARY KEY (scope_key, plugin_id, account_id, grain, day)
);
CREATE TABLE measure_metrics_reach (
  scope_key TEXT NOT NULL, plugin_id TEXT NOT NULL, account_id TEXT NOT NULL,
  grain TEXT NOT NULL, day_start TEXT NOT NULL, day_end TEXT NOT NULL,
  sync_id TEXT NOT NULL, retrieved_at INTEGER NOT NULL, reach_json TEXT NOT NULL,
  PRIMARY KEY (scope_key, plugin_id, account_id, grain, day_start, day_end)
);
DROP TABLE measure_metrics_day;
DROP TABLE measure_metrics_batch;
