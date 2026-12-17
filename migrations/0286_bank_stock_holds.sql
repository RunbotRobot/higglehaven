-- #5141 (part of #5126): stock held for a bank payment while it is on its way.
--
-- A card payment is over in seconds, so stock is taken when its order is recorded. A bank payment is on its way for up to four
-- business days, and a product with a stock count could be sold to someone else in that time, leaving the seller owing a unit
-- they do not have. So when a bank payment is first known to be on its way, the quantity it pays for is taken out of
-- catalog_templates.stock_quantity at once and recorded here, one row per payment and product. Stock therefore keeps meaning
-- "what can still be sold". When the payment arrives the order consumes the row instead of taking stock a second time; when it
-- fails the quantity goes back.
--
-- quantity: what was actually taken, which is less than what the payment is for when less was left (0 when none was).
-- applied: 0 for the instant between writing the row and taking the stock (both happen in one batch), 1 after. Only an applied
--          row is ever consumed or given back.
-- No foreign keys: a product or a payment record that is removed must not take the record of a held unit with it; a row whose
-- product is gone gives nothing back and is deleted with the others when its payment ends.
CREATE TABLE bank_stock_holds (
  payment_intent_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (payment_intent_id, template_id)
);
