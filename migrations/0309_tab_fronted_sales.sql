-- #5814 (leaf 8 of #5795, slice c; the owner's price model of 2026-12-26: a tab "pays its seller in full at the sale").
-- Only columns. Nothing reads them until the tab is priced by the model with both switches on (BANK_PRICE_MODEL_ENABLED and
-- TAB_PURCHASES_ENABLED, both off), and the step that writes them (worker/lib/tab-front.js) is not wired to a route in this slice.
--
-- A tab sale whose seller is paid at the sale ("fronted") is a real order from that moment: a cart order of one line with no payment yet.
--
-- purchases.tab_id: the tab a fronted order was sold on. Set when the order is written and never cleared. While payment_intent_id is NULL
--   the order is fronted and not yet collected (it is not the no-card path, which has no tab); at collection the row gets the collecting
--   payment's id, so a later refund or dispute finds the charge the way any cart line's does. NULL on every other order.
-- basket_orders.tab_id: the same, on the fronted sale's own order, which is written `paid` with no payment so the sweep that closes unpaid
--   payment sheets never touches it.
-- basket_orders.tab_transfer_attempts: how many times Stripe has refused the seller's Transfer for a fronted order. The Transfer is made
--   from higglehaven's balance, which can be short; Stripe saves a refusal under its key for a day, so each try after a refusal uses the
--   next key (as a held sale's late Transfer does, #5272).
-- basket_orders.tab_collected_cents: on an order that collects a tab, the part of its total that pays for orders already written (their
--   bank prices and the tax they were sold with), which are not lines of it. 0 on every other order.
-- purchase_tab_lines.order_purchase_id: the fronted order of a tab line (the purchases row). NULL for a line that is not fronted: that
--   line is not an order until its tab is collected, as every tab line was before this.
-- sellers.tab_fronted_units: what a seller has been fronted on tabs not yet collected, in units (a millionth of a cent) of their exact 97%,
--   so it does not depend on which whole cents their carry happened to send. The cap ($5.00) is held by a guarded UPDATE on it.
ALTER TABLE purchases ADD COLUMN tab_id TEXT;
ALTER TABLE basket_orders ADD COLUMN tab_id TEXT;
ALTER TABLE basket_orders ADD COLUMN tab_transfer_attempts INTEGER NOT NULL DEFAULT 0 CHECK (tab_transfer_attempts >= 0);
ALTER TABLE basket_orders ADD COLUMN tab_collected_cents INTEGER NOT NULL DEFAULT 0 CHECK (tab_collected_cents >= 0);
ALTER TABLE purchase_tab_lines ADD COLUMN order_purchase_id TEXT;
ALTER TABLE sellers ADD COLUMN tab_fronted_units INTEGER NOT NULL DEFAULT 0 CHECK (tab_fronted_units >= 0);
-- The fronted orders of one tab (collection, and a refund before it), and the fronted orders still waiting for their Transfer.
CREATE INDEX IF NOT EXISTS idx_purchases_tab ON purchases(tab_id) WHERE tab_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_basket_orders_tab ON basket_orders(tab_id) WHERE tab_id IS NOT NULL;
