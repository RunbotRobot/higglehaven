-- #5921 leaf 3, slice 1 (design on the issue): what a seller owes higglehaven for a card dispute they lost. The provider takes its fee (about $15) from
-- the platform when a dispute opens and does not give it back; the owner decided a lost dispute's fee is the seller's cost. It cannot come out of the
-- transfer reversal of leaf 2 (a reversal cannot exceed the transfer), so it is a debt: one row per dispute and seller, written when the dispute closes
-- lost (worker/lib/seller-debts.js), only for a seller with a dispute_recoveries row (so only while DISPUTE_COST_TO_SELLER_ENABLED was on when the
-- dispute opened). This slice RECORDS it and moves no money; collecting it is the next slice.
--   fee_cents         what this seller owes: the whole fee, or for a cart that held several sellers' lines, their part in proportion to their shares
--   collected_cents   what has been taken from them so far (0 until the collector exists)
--   state             open (owes something), collected (collected_cents = fee_cents), written_off (the owner chose not to collect)
-- Nothing about a person is kept: ids and amounts only.
CREATE TABLE IF NOT EXISTS seller_debts (
  dispute_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  purchase_id TEXT NOT NULL,
  fee_cents INTEGER NOT NULL CHECK (fee_cents > 0),
  collected_cents INTEGER NOT NULL DEFAULT 0 CHECK (collected_cents >= 0),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'collected', 'written_off')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (dispute_id, seller_id)
);

CREATE INDEX IF NOT EXISTS idx_seller_debts_open ON seller_debts (seller_id) WHERE state = 'open';
