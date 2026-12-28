-- #5921 leaf 6 (the design on the issue: the operator is emailed when a card dispute opens): operator_alert_switches gains a fourth kind,
-- 'dispute_opened', its own switch like the others. The table's CHECK names the kinds and SQLite cannot change a CHECK in place, so the
-- table is rebuilt with its rows kept (a missing row still means on), the way migration 0305 added 'state_threshold'.
CREATE TABLE operator_alert_switches_new (
  kind TEXT PRIMARY KEY CHECK (kind IN ('new_account', 'arrival', 'state_threshold', 'dispute_opened')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO operator_alert_switches_new (kind, enabled, updated_at) SELECT kind, enabled, updated_at FROM operator_alert_switches;
DROP TABLE operator_alert_switches;
ALTER TABLE operator_alert_switches_new RENAME TO operator_alert_switches;
