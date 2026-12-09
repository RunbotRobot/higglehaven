-- #5187 (leaf 1 and 2): every card payment carries a short order code, sent to the card network as the statement
-- descriptor suffix and kept here on each purchase the payment made (a cart is one charge, so its lines share one code).
-- Stored from the PaymentIntent's own metadata when the payment is finalized. Orders made before this have none: they were
-- charged without a suffix, so there is no statement line to match.
ALTER TABLE purchases ADD COLUMN order_code TEXT;
CREATE INDEX IF NOT EXISTS idx_purchases_order_code ON purchases(order_code) WHERE order_code IS NOT NULL;
