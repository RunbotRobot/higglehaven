-- #5910 (leaf 5): a seller may take a payout sooner than the free one, for the provider's charge (the paid payout, "take it now"). It is one more
-- kind of row in the same table: at most one a month per seller (the unique index on seller, month and kind), its own run id, and the charge
-- is taken from the seller's own earlier Transfers before the payout is sent, so `fee_taken_cents` records how much of it has already been taken
-- (a retry takes only the rest, and never takes it twice). The table is rebuilt because a CHECK cannot be widened in place; it holds nothing yet
-- (SELLER_PAYOUT_SCHEDULE_ENABLED has never been on).
CREATE TABLE seller_payout_runs_new (
  run_id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL,
  stripe_account_id TEXT NOT NULL,
  month TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('free', 'paid')),
  amount_cents INTEGER NOT NULL,
  provider_charge_cents INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('started', 'sent', 'failed')),
  stripe_payout_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  paid_confirmed_at TEXT,
  fee_taken_cents INTEGER NOT NULL DEFAULT 0
);
INSERT INTO seller_payout_runs_new (run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state, stripe_payout_id, attempts, last_error, created_at, updated_at, paid_confirmed_at)
  SELECT run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state, stripe_payout_id, attempts, last_error, created_at, updated_at, paid_confirmed_at FROM seller_payout_runs;
DROP TABLE seller_payout_runs;
ALTER TABLE seller_payout_runs_new RENAME TO seller_payout_runs;
CREATE UNIQUE INDEX idx_seller_payout_runs_seller_month ON seller_payout_runs(seller_id, month, kind);
