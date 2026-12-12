-- #5320 (owner, 2026-12-12, an hour after their first public post): "Can you email me any time someone signs up or logs in?"
-- The site tells the operator, at the moment it happens, when a real person arrives (worker/lib/operator-alerts.js).
--
-- users.operator_alerts_excluded: the owner's own test accounts, ticked from the admin Users table, are left out of these emails.
-- users.operator_arrival_alert_at: when this person's last arrival email was claimed, so one person is mailed at most once per
--   quiet period (30 minutes) however often they sign in or reload.
-- operator_alert_switches: one row per kind of email ('new_account', 'arrival'); no row means on. The admin dashboard turns a kind off.
ALTER TABLE users ADD COLUMN operator_alerts_excluded INTEGER NOT NULL DEFAULT 0 CHECK (operator_alerts_excluded IN (0, 1));
ALTER TABLE users ADD COLUMN operator_arrival_alert_at TEXT;
CREATE TABLE operator_alert_switches (
  kind TEXT PRIMARY KEY CHECK (kind IN ('new_account', 'arrival')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
