-- #5140 (part of #5126), slice 2: a bank payment while it settles. A card payment succeeds while the shopper is still on
-- the sheet; a bank payment (ACH Direct Debit) takes up to four business days, and for one product no row exists until the
-- payment is finalized (its figures ride in the PaymentIntent's metadata). So a payment that is on its way needs somewhere
-- to wait where My purchases can list it and a failure can be told to the right person.
--
-- One row per bank PaymentIntent. `processing` while the debit is on its way, `succeeded` once the order has been made
-- through the usual finalize, `failed` when the debit did not go through (nothing is delivered and nobody is paid for a
-- failed one). `status_event_at` is Stripe's own `created` time (seconds) of the newest event applied, so an event that
-- arrives out of order cannot move a row backwards (the same guard as sellers.stripe_event_created_at, migration 0179).
-- `basket_order_id` is for a cart's one payment (a later slice); NULL for one product. `product_name` is the order in the
-- buyer's words, kept here so the row still names what was bought if the product is removed while the payment settles.
-- Keyed on the account (user_id) as plain TEXT without a foreign key, like basket_orders (0250): it is the record of a
-- payment and must outlive a builder profile reset. `buyer_builder_id` is only where the notice is sent.
CREATE TABLE IF NOT EXISTS bank_payments (
  payment_intent_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  buyer_builder_id TEXT,
  basket_order_id TEXT,
  product_name TEXT NOT NULL,
  product_count INTEGER NOT NULL DEFAULT 1 CHECK (product_count >= 1),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  status TEXT NOT NULL CHECK (status IN ('processing', 'succeeded', 'failed')),
  status_event_at INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_bank_payments_user ON bank_payments(user_id, status, created_at);
