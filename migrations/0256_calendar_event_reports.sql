-- #4768: a report for a community calendar event, the surface where an organiser's words reach everyone standing at
-- the calendar with no way to report them ("Parity across sibling surfaces", the same gap #4722 closed for
-- sign-posts). Same shape as sign_post_reports: keyed on the two accounts only, one row per reporter and reported
-- pair (a repeat collapses into the pair's one Control Room card, with the event named in the card's note), an
-- optional reason of at most 280 characters. The report holds no event text; the card's note quotes what it said
-- when it was reported, so an admin can act even if the organiser edits it.
CREATE TABLE calendar_event_reports (
  report_id TEXT PRIMARY KEY,
  reporter_user_id TEXT,
  reported_user_id TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX idx_calendar_event_reports_pair ON calendar_event_reports(reporter_user_id, reported_user_id);
CREATE INDEX idx_calendar_event_reports_reported_user ON calendar_event_reports(reported_user_id, created_at);
