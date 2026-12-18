-- #5272 leaf 1: the ledger of a seller's share held until they finish payout set-up. Nothing writes to it yet, and nothing will
-- until HELD_SALES_ENABLED is switched on by the owner.
--
-- A held sale is a charge on the platform with nothing transferred; this row says how much of it is the seller's and still owed to them.
-- amount_cents: the seller's part (price + shipping less the 3% commission), what the cap and the safe-payout figure add up while held.
-- state:        held -> transferred (the late Transfer was made; transfer_id set) | voided (a refund or lost dispute took the sale back,
--               nothing was ever sent). transferred and voided are final.
-- No foreign keys: the record of what is owed must outlive a product, a seller profile or an order row being removed.
CREATE TABLE held_seller_shares (
  purchase_id TEXT NOT NULL PRIMARY KEY,
  seller_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held', 'transferred', 'voided')),
  transfer_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ended_at TEXT
);
CREATE INDEX idx_held_seller_shares_seller ON held_seller_shares(seller_id, state);
