-- #5758 slice 2 (the owner's "make an avatar from a picture"): the server job that takes a finished model (a video_generation_jobs row
-- that completed) through the skeleton steps to a worn avatar: a rig check, the rig, the stock clips, then the checks an uploaded avatar gets.
-- A sibling of video_generation_jobs, not more stages on it: that table's CHECK, its one-pending-per-builder index and its terminal guard
-- all assume one provider task (worker/lib/avatar-generation.js, design note on #5758).
--
-- stage:        'checking' | 'rigging' | 'clips' | 'storing' (where a running job is; a finished one keeps its last).
-- *_task_id:    the provider's task for each step, set once by the call that claimed the step.
-- credits_refundable: what a failure that is ours or the provider's gives back: the model step's credit plus the extra ones taken here.
-- model_job_id is unique: one avatar attempt per finished model, so a refunded failure cannot be repeated against the same model.
CREATE TABLE avatar_generation_jobs (
  job_id TEXT PRIMARY KEY,
  builder_id TEXT NOT NULL REFERENCES builders(builder_id) ON DELETE CASCADE,
  model_job_id TEXT NOT NULL UNIQUE REFERENCES video_generation_jobs(job_id) ON DELETE CASCADE,
  stage TEXT NOT NULL DEFAULT 'checking' CHECK (stage IN ('checking', 'rigging', 'clips', 'storing')),
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'complete', 'failed')),
  check_task_id TEXT,
  rig_task_id TEXT,
  retarget_task_id TEXT,
  model_url TEXT,
  error_message TEXT,
  failure_detail TEXT,
  credits_refundable INTEGER NOT NULL DEFAULT 0,
  store_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at TEXT
);
CREATE INDEX idx_avatar_generation_jobs_builder ON avatar_generation_jobs (builder_id, created_at);
-- One running avatar job per builder: each is a billed provider sequence.
CREATE UNIQUE INDEX idx_avatar_generation_jobs_one_running ON avatar_generation_jobs (builder_id) WHERE processed_at IS NULL;
