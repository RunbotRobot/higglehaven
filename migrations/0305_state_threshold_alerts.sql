-- #5745 (owner, 2026-12-25: "Please monitor these states when the time comes and let me know when we near thresholds."): the site tells the
-- operator, by the email of #5320, when sales delivered to a state other than Washington reach 50% and then 80% of that state's threshold for
-- collecting its sales tax (worker/lib/state-threshold-alerts.js, shared/state-sales-tax-thresholds.js). Nothing a buyer is charged changes.
--
-- operator_alert_switches gains a third kind, 'state_threshold': the table's CHECK names the kinds, and SQLite cannot change a CHECK in place, so
-- the table is rebuilt with its rows kept (a missing row still means on).
-- state_threshold_alerts: one row per (state, level, period) already told, so each level is mailed once per state per period, never daily.
-- `period` is the measuring window the share was read in ('cy-2026' a calendar year, 'r-2026' a rolling twelve months first seen that year).
CREATE TABLE operator_alert_switches_new (
  kind TEXT PRIMARY KEY CHECK (kind IN ('new_account', 'arrival', 'state_threshold')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO operator_alert_switches_new (kind, enabled, updated_at) SELECT kind, enabled, updated_at FROM operator_alert_switches;
DROP TABLE operator_alert_switches;
ALTER TABLE operator_alert_switches_new RENAME TO operator_alert_switches;

CREATE TABLE state_threshold_alerts (
  state_code TEXT NOT NULL,
  level INTEGER NOT NULL CHECK (level IN (50, 80)),
  period TEXT NOT NULL,
  share_bps INTEGER NOT NULL,
  sales_cents INTEGER NOT NULL,
  orders INTEGER NOT NULL,
  told_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (state_code, level, period)
);
