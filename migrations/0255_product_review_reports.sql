-- #4767: a report for a product review, the same gap #4722 closed for sign-posts (a reader reads another person's words
-- with no way to report them; products, nearby chat, voice and direct messages each have one: "Parity across sibling
-- surfaces"). Same shape as sign_post_reports: keyed on the two accounts only, one row per reporter and reported pair
-- (a repeat collapses into the pair's one Control Room card, with the review named in the card's note), an optional
-- reason of at most 280 characters. The report holds no review text; the card's note quotes it as it read when reported.
CREATE TABLE product_review_reports (
  report_id TEXT PRIMARY KEY,
  reporter_user_id TEXT,
  reported_user_id TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX idx_product_review_reports_pair ON product_review_reports(reporter_user_id, reported_user_id);
CREATE INDEX idx_product_review_reports_reported_user ON product_review_reports(reported_user_id, created_at);
