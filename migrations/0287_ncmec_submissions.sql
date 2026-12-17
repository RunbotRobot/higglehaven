-- #5425 (leaf B of #3042): one row per attempt to send a recorded NCMEC report (ncmec_reports) to NCMEC's CyberTipline API
-- (worker/lib/ncmec-submission.js). Insert-only like ncmec_reports: a legal-reporting record is never edited or dropped by a later
-- code path, so the triggers below abort any UPDATE or DELETE. No foreign keys, for the reason ncmec_reports has none.
-- state: 'finished' (NCMEC accepted and finished the report) or 'failed' (the report has NOT been sent; failed_step says where it
-- stopped and error says why, in words with no response body). files_json holds one entry per preserved file with its result
-- ({ok, fileId?, step?}) and never a name, key or any content. At most one 'finished' row per report, so a report is never
-- finished twice.
CREATE TABLE ncmec_submissions (
  submission_id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('finished', 'failed')),
  ncmec_report_id TEXT,
  files_json TEXT NOT NULL DEFAULT '[]',
  failed_step TEXT,
  error TEXT,
  request_id TEXT,
  submitted_by_admin_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_ncmec_submissions_report ON ncmec_submissions (report_id, created_at DESC);
CREATE UNIQUE INDEX idx_ncmec_submissions_one_finished ON ncmec_submissions (report_id) WHERE state = 'finished';
CREATE TRIGGER ncmec_submissions_no_update
BEFORE UPDATE ON ncmec_submissions
BEGIN
  SELECT RAISE(ABORT, 'ncmec_submissions rows are immutable');
END;
CREATE TRIGGER ncmec_submissions_no_delete
BEFORE DELETE ON ncmec_submissions
BEGIN
  SELECT RAISE(ABORT, 'ncmec_submissions rows are immutable');
END;
