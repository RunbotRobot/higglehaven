-- #5140 (part of #5126): a bank payment for one product is recorded from the moment it is made, so it can be found before the
-- same product is paid for a second time (the design is on #5140, 2026-12-15).
--
-- Until now a row began at `processing`. A bank payment for one product that the shopper has not finished (a bank account
-- waiting on two small deposits, or a sheet left open) had no row anywhere, so buying the same product by card in those
-- days was not stopped and both payments could complete. A cart's payment has its order row for this; one product has none.
--
-- Two new states: `started` (made, not yet on its way: never listed in My purchases) and `cancelled` (cancelled at Stripe
-- because another payment for the same product replaced it, or because nobody finished it in the eleven days it is kept;
-- final, like `succeeded`). And `instance_id` and `template_id`, the placed product and the product a one-product payment
-- is for (NULL for a cart's payment, whose order lines hold them), which is what a purchase looks its earlier payments up
-- by: the placed product for something that can be bought again, the product itself for an avatar or an animation, which
-- a buyer owns once wherever it was placed.
--
-- SQLite cannot widen a CHECK in place, so the table is rebuilt: a new table, every row copied, the old one dropped, the
-- new one renamed. Nothing references bank_payments (no foreign key points at it), and it has no rows on the live site
-- (the payment switch has never been on).
CREATE TABLE bank_payments_rebuilt (
  payment_intent_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  buyer_builder_id TEXT,
  basket_order_id TEXT,
  instance_id TEXT,
  template_id TEXT,
  product_name TEXT NOT NULL,
  product_count INTEGER NOT NULL DEFAULT 1 CHECK (product_count >= 1),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  status TEXT NOT NULL CHECK (status IN ('started', 'processing', 'succeeded', 'failed', 'cancelled')),
  status_event_at INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO bank_payments_rebuilt
  (payment_intent_id, user_id, buyer_builder_id, basket_order_id, product_name, product_count, quantity, amount_cents, status, status_event_at, created_at, updated_at)
SELECT payment_intent_id, user_id, buyer_builder_id, basket_order_id, product_name, product_count, quantity, amount_cents, status, status_event_at, created_at, updated_at
FROM bank_payments;
DROP TABLE bank_payments;
ALTER TABLE bank_payments_rebuilt RENAME TO bank_payments;
CREATE INDEX IF NOT EXISTS idx_bank_payments_user ON bank_payments(user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_bank_payments_product ON bank_payments(user_id, instance_id, status);
