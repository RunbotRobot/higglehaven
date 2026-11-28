-- #4722: a report for a sign-post, the one place a person reads another person's words with no way to report
-- them ("Parity across sibling surfaces": products have flags, nearby chat, voice and direct messages have conduct
-- reports). Same shape as direct_message_reports: keyed on the two accounts only, one row per reporter and reported
-- pair (a repeat from the same reporter collapses into the pair's one Control Room card, with the post named in
-- the card's note), an optional reason of at most 280 characters. The report holds no post text; the card's note
-- names the post and quotes what it said when it was reported, so an admin can act even if the author edits it.
CREATE TABLE sign_post_reports (
  report_id TEXT PRIMARY KEY,
  reporter_user_id TEXT,
  reported_user_id TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX idx_sign_post_reports_pair ON sign_post_reports(reporter_user_id, reported_user_id);
CREATE INDEX idx_sign_post_reports_reported_user ON sign_post_reports(reported_user_id, created_at);
