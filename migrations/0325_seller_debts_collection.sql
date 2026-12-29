-- #5921 leaf 3, slice 2: the collector of a seller's debt for a lost dispute's provider fee (worker/lib/seller-debt-collector.js). It takes what it can of
-- an open debt by reversing part of the seller's own earlier Transfers (newest first; the provider does not charge for a reversal), by a plan that is
-- fixed and stored before anything is reversed, the way a paid payout takes its charge (worker/lib/seller-paid-payout.js). A reversal carries the debt's
-- key in its metadata so one that landed is found again and never made twice.
--   fee_plan_json     the reversals planned for this debt so far: [{ id (the Transfer), amount, n }]; NULL until a first plan is stored
--   attempts          tries that took nothing or were refused; after a few the cron tries it once an hour (the rule of a waiting put-back)
--   last_error        why the last try stopped, for the owner's list; never shown to the seller
ALTER TABLE seller_debts ADD COLUMN fee_plan_json TEXT;
ALTER TABLE seller_debts ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE seller_debts ADD COLUMN last_error TEXT;
