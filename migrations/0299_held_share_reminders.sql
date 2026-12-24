-- #5272: which reminder a seller with sales held for them has last been sent (0, 7, 30 or 60 days, HELD_REMINDER_DAYS), so each is sent once.
-- The row goes when nothing is held for the seller any more, so a later held sale starts the reminders again. Nothing writes here until
-- HELD_SALES_ENABLED is switched on by the owner. No foreign keys: it is a record of what was sent, not of what exists.
CREATE TABLE held_share_reminders (
  seller_id TEXT NOT NULL PRIMARY KEY,
  last_days INTEGER NOT NULL,
  sent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
