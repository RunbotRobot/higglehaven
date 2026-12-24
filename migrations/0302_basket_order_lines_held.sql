-- #5272: whether a line of a cart order was sold as a held sale (its seller had no complete payout account when the cart was paid, with
-- HELD_SALES_ENABLED on). Decided when the order is made and read at finalize, which writes the line's row in the held ledger with its
-- order row, so what was sold as held never depends on the seller's state when the payment's webhook arrives. 0 on every line until the
-- switch is on.
ALTER TABLE basket_order_lines ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
