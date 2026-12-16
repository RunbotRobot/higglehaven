-- #5398 (leaf of #5397, the owner's "can we monitor their experience for testing purposes?"): the steps of a model attempt that only the
-- browser knows (the four views shown, a view changed, the sizes step reached, sizes typed, each side set apart, turned with the rings,
-- left before sending). Named steps only, from a fixed list: no free text, no video, no pixels, nothing about anyone outside the Sell flow.
-- One row per (attempt, step): a step is noted the first time it happens in an attempt, so an attempt has at most ten rows.
-- `attempt_key` is made by the page when the seller picks a video; `job_id` is added by the `sent` step, which is what ties the
-- steps to the video job the admin attempts list reads. Kept 90 days (the purge runs as events arrive, in worker/lib/video-attempt-events.js).
CREATE TABLE video_attempt_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  attempt_key TEXT NOT NULL,
  step TEXT NOT NULL CHECK (step IN ('video_chosen', 'views_shown', 'view_changed', 'sent', 'sizes_reached', 'size_typed', 'sides_set_apart', 'turned_with_rings', 'left_before_sending')),
  job_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (attempt_key, step)
);
CREATE INDEX idx_video_attempt_events_job ON video_attempt_events (job_id);
CREATE INDEX idx_video_attempt_events_created ON video_attempt_events (created_at);
