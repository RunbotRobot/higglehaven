-- #4769: a report for a shared bundle's name, the last place a person reads another person's words with no way to
-- report them (#4722 closed the same gap for sign-posts; "Parity across sibling surfaces": products have flags, nearby
-- chat, voice, direct messages and sign-posts have conduct reports). Same shape as sign_post_reports: keyed on the
-- two accounts only, one row per reporter and reported pair (a repeat from the same reporter collapses into the
-- pair's one Control Room card, with the bundle named in the card's note), an optional reason of at most 280
-- characters. The report holds no bundle text; the card's note names the bundle and quotes its name as it read when
-- reported, so an admin can act even if the author renames it.
CREATE TABLE bundle_reports (
  report_id TEXT PRIMARY KEY,
  reporter_user_id TEXT,
  reported_user_id TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX idx_bundle_reports_pair ON bundle_reports(reporter_user_id, reported_user_id);
CREATE INDEX idx_bundle_reports_reported_user ON bundle_reports(reported_user_id, created_at);
