-- #5910 (leaf 4b, from the second read of #5935): a payout the provider accepts can still fail afterwards (a bad bank account) or be cancelled,
-- and then the money returns to the seller's balance. `sent` only means "the provider took the request", so the job looks at each sent payout
-- once a day until the provider says it is paid: this column is set then. A payout found failed or cancelled puts its run back to `failed`, and
-- the next look pays again under a new key.
ALTER TABLE seller_payout_runs ADD COLUMN paid_confirmed_at TEXT;
