-- #5910 (leaf 4): the platform's own payouts to sellers. With a seller's connected account on a manual payout schedule (leaf 3,
-- SELLER_PAYOUT_SCHEDULE_ENABLED, off), the provider no longer sends the balance out every day; a daily job pays a seller once their balance
-- reaches the break-even floor (worker/lib/provider-payout-charges.js), at most once a calendar month (UTC). One row per seller per month for
-- the free payout: the unique index is what makes "once a month" true however the job is retried, and the row's id is the payout's
-- metadata, so a payout the provider made but whose answer was lost is found again and never made twice.
CREATE TABLE seller_payout_runs (
  run_id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL,
  stripe_account_id TEXT NOT NULL,
  month TEXT NOT NULL,                       -- 'YYYY-MM', UTC
  kind TEXT NOT NULL CHECK (kind IN ('free')),  -- the paid payout and the two-year case are later leaves
  amount_cents INTEGER NOT NULL,             -- what was asked to be sent to the seller's bank
  provider_charge_cents INTEGER NOT NULL,    -- what the provider is expected to charge the platform for it (leaf 1's figure)
  state TEXT NOT NULL CHECK (state IN ('started', 'sent', 'failed')),
  stripe_payout_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,                           -- the platform's own words, never shown to a person
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_seller_payout_runs_seller_month ON seller_payout_runs(seller_id, month, kind);

-- When each seller's balance was last looked at, so the daily job (which looks at a few sellers a run, to stay inside a Worker's
-- request limits) goes round all of them. Built for today's size: at a few hundred sellers it must look at more per run or run more often.
CREATE TABLE seller_payout_checks (
  seller_id TEXT PRIMARY KEY,
  last_checked_at TEXT NOT NULL,
  last_available_cents INTEGER
);
