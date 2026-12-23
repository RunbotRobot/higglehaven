-- #5135 (tab): how a charging tab is being paid. NULL is the off-session charge of worker/lib/tab-charge.js (the saved card, no one at a sheet; the cron may resume it).
-- 'interactive' is a tab carried by the payment sheet of an ordinary cart payment (the shopper confirms it on their own sheet): the cron must never confirm that
-- payment with the saved card, and when the sheet is abandoned the tab goes back to open (nothing was refused), not to failed.
ALTER TABLE purchase_tabs ADD COLUMN charge_mode TEXT CHECK (charge_mode IS NULL OR charge_mode IN ('interactive'));
