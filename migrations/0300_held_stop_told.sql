-- #5272: when the seller was told that their priced products are not on sale because their oldest held sale has passed the longest hold
-- (HELD_MAX_DAYS, empty as it ships, so nothing writes here). One notice per run of held sales: the row goes when nothing is held for the
-- seller any more (worker/lib/held-sales-reminders.js), so a later run tells them again.
ALTER TABLE held_share_reminders ADD COLUMN stopped_told_at TEXT;
