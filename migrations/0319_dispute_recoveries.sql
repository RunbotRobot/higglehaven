-- #5921 leaf 2: what was taken back from a seller when a card dispute opened on one of their orders, and what was sent
-- back to them when the dispute was won. One row per order and dispute (a cart's dispute reaches every line, each with its
-- own seller and Transfer; an order can be disputed again after a win). Written only while DISPUTE_COST_TO_SELLER_ENABLED
-- is on; a row that exists is honoured however the switch stands afterwards (money taken is sent back on a win).
--   disputed_cents      this order's part of what the dispute took, in the charge's own terms (price, card charge and tax)
--   seller_share_cents  what the seller held of that part
--   recovered_cents     what the seller is out: the Transfer reversed, less the commission handed back to them
--   recovery_state      recovered | partly | not_recovered | nothing_to_recover (the words bank_returns uses)
--   put_back_state      NULL while the dispute is open; on a win: sent (the Transfer exists), waiting (Stripe refused it or
--                       the seller cannot be paid now; the cron tries again), none (nothing had been taken)
-- Nothing about a person is kept: ids and amounts only.
CREATE TABLE IF NOT EXISTS dispute_recoveries (
  purchase_id TEXT NOT NULL,
  dispute_id TEXT NOT NULL,
  payment_intent_id TEXT,
  seller_id TEXT,
  disputed_cents INTEGER NOT NULL DEFAULT 0,
  seller_share_cents INTEGER NOT NULL DEFAULT 0,
  recovered_cents INTEGER NOT NULL DEFAULT 0,
  recovery_state TEXT NOT NULL CHECK (recovery_state IN ('recovered', 'partly', 'not_recovered', 'nothing_to_recover')),
  put_back_state TEXT CHECK (put_back_state IN ('sent', 'waiting', 'none')),
  put_back_cents INTEGER NOT NULL DEFAULT 0,
  put_back_transfer_id TEXT,
  put_back_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (purchase_id, dispute_id)
);

CREATE INDEX IF NOT EXISTS idx_dispute_recoveries_waiting ON dispute_recoveries (put_back_state) WHERE put_back_state = 'waiting';
CREATE INDEX IF NOT EXISTS idx_dispute_recoveries_seller ON dispute_recoveries (seller_id);
