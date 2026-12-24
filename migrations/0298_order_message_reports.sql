-- #5603 (leaf 4 of #5596): a conduct report made from an order thread. Unlike direct_message_reports (0236), which by design never holds a
-- message, a report about an order thread keeps a copy of the reported message and up to five around it, taken at the moment the reporter
-- reports ("a report copies the reported message and up to five messages around it", the design on #5596), because an admin cannot
-- otherwise judge "the seller threatened me about a refund". An admin reads only this copy, never the live thread, and the reported person
-- is not told. Keyed on the two accounts like its siblings (one row per reporter and reported pair, which fileConductReport relies on);
-- thread_id, message_id and copy are filled in right after the row is filed.
CREATE TABLE order_message_reports (
  report_id TEXT PRIMARY KEY,
  reporter_user_id TEXT,
  reported_user_id TEXT,
  reason TEXT,
  thread_id TEXT,
  message_id TEXT,
  copy TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX idx_order_message_reports_pair ON order_message_reports(reporter_user_id, reported_user_id);
CREATE INDEX idx_order_message_reports_reported_user ON order_message_reports(reported_user_id, created_at);
