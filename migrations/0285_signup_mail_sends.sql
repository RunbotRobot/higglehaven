-- #5401: one row per verification email sent on a sign-up (worker/lib/auth-routes.js). The mail provider's free plan allows 100 emails a
-- day for everything, so sign-up mail has its own daily ceiling and the rest is left for password resets, signed-in resends and the
-- operator's alerts. A slot is claimed by one conditional INSERT before sending; over the ceiling the account is still created.
CREATE TABLE signup_mail_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sent_at INTEGER NOT NULL
);
CREATE INDEX idx_signup_mail_sends_sent_at ON signup_mail_sends (sent_at);
