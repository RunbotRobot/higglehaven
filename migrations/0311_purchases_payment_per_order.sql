-- #5814 (leaf 8 of #5795, slice d): one payment may be the payment of more than one cart order's rows.
--
-- A tab sale whose seller is paid at the sale is its own cart order of one line, written with no payment (migration 0309). When the tab is
-- collected, that order's row is given the collecting payment's id, so a later refund or dispute finds the charge the way any cart line's
-- does. Several fronted orders (each line 1 of its own order) and the collecting order's own lines then share one payment, which the index
-- of 0250 forbids: it allows one row for each (payment, line number).
--
-- The index now also names the order. Nothing it guarded is given up: a one-product purchase has no order (the three values are the payment,
-- '', 0, one row as before), and a cart's payment belongs to one order (basket_orders.payment_intent_id is UNIQUE), so for every row written
-- so far (payment, order, line) is unique exactly when (payment, line) is. A second finalize of the same payment still loses to the first.
--
-- purchases.tab_collected_at: when a fronted order's tab was collected (the moment its row got the payment's id). The sales tax a fronted
-- order was sold with is collected then, not at the sale, so the tax report counts it in the quarter of this date. NULL on every other order.
ALTER TABLE purchases ADD COLUMN tab_collected_at TEXT;
DROP INDEX IF EXISTS idx_purchases_payment_intent_id;
CREATE UNIQUE INDEX idx_purchases_payment_intent_id ON purchases(payment_intent_id, COALESCE(basket_order_id, ''), COALESCE(basket_line_no, 0)) WHERE payment_intent_id IS NOT NULL;
