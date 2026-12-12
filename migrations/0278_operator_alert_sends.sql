-- #5320 (slice 3): one row per email the site sends the operator when a person arrives (worker/lib/operator-alerts.js).
-- Two jobs. A cap: no more than OPERATOR_ALERTS_PER_DAY in any rolling 24 hours, so a burst of sign-ups cannot use up the mail
-- provider's daily allowance that real verification emails share (a slot is claimed by one conditional INSERT before sending).
-- And a once-only key: dedupe_key is unique where set, so "passed the age step" (key age_step:<user>) is sent once however many
-- paths (the card step, the ID webhook, the status poll) report it.
CREATE TABLE operator_alert_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sent_at INTEGER NOT NULL,
  dedupe_key TEXT UNIQUE
);
CREATE INDEX idx_operator_alert_sends_sent_at ON operator_alert_sends (sent_at);
