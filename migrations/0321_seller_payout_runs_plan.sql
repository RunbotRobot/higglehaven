-- #5910 (leaf 5b, from the second read of #5949): the paid payout takes the provider's charge by reversing parts of the seller's own Transfers.
-- `fee_plan_json` is that plan, fixed once and stored before the first reversal is made ([{ "id": transfer, "amount": cents }]), so a retry or a
-- request made at the same moment carries the same idempotency keys and never works the amounts out afresh; `locked_at` is the claim that lets only
-- one request at a time work on a run.
ALTER TABLE seller_payout_runs ADD COLUMN fee_plan_json TEXT;
ALTER TABLE seller_payout_runs ADD COLUMN locked_at TEXT;
