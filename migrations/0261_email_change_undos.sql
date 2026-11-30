-- #4866: the "this was not me" link in the notice sent to the address an account had until now. One row per email change:
-- the link is good once, for 72 hours (UNDO_WINDOW_MS in worker/lib/auth-routes.js), and puts previous_email back.
-- Only the sha256 of the random token is stored, as for password_reset_tokens. removed_email is the address that was set,
-- kept so it can be told the change was undone. A security record: never exported, gone with the account.
CREATE TABLE email_change_undos (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  previous_email TEXT NOT NULL,
  previous_email_canonical TEXT NOT NULL,
  removed_email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_email_change_undos_user ON email_change_undos(user_id, expires_at);
