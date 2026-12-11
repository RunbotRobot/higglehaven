-- #5112 (Washington sales tax 4/9, part of #1402): what a sale was charged in sales tax, kept on the order. Everything stays
-- behind SALES_TAX_ENABLED (off): nothing writes a tax yet (the checkout leaves #5113 and #5114 do), so every row reads 0 and
-- NULL, which is exactly today's behaviour. Existing rows are not rewritten.
--
--   tax_cents          the tax charged on top of total_cents (goods plus shipping). total_cents, commission_cents and the shares
--                      are unchanged by tax: they are taken on the price before tax.
--   tax_rate_bps       the combined rate the state answered, in basis points (NULL when no tax was worked out).
--   tax_location_code  the state's location code for the delivery address, which the quarterly return reports by (#5117).
--
-- Fixed when the order is made: the triggers below refuse to change any of the three afterwards, so a refund, a status change or
-- a later rate change can never rewrite what a buyer was charged. A refund returns tax from these figures (#5115); it does not
-- edit them.
ALTER TABLE purchases ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0);
ALTER TABLE purchases ADD COLUMN tax_rate_bps INTEGER CHECK (tax_rate_bps IS NULL OR (tax_rate_bps >= 0 AND tax_rate_bps < 10000));
ALTER TABLE purchases ADD COLUMN tax_location_code INTEGER;

-- The cart's lines carry the same three, locked at checkout like their other amounts, so a line finalized later is recorded as quoted.
ALTER TABLE basket_order_lines ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0);
ALTER TABLE basket_order_lines ADD COLUMN tax_rate_bps INTEGER CHECK (tax_rate_bps IS NULL OR (tax_rate_bps >= 0 AND tax_rate_bps < 10000));
ALTER TABLE basket_order_lines ADD COLUMN tax_location_code INTEGER;

CREATE TRIGGER purchases_tax_fixed BEFORE UPDATE OF tax_cents, tax_rate_bps, tax_location_code ON purchases
FOR EACH ROW
WHEN NEW.tax_cents IS NOT OLD.tax_cents OR NEW.tax_rate_bps IS NOT OLD.tax_rate_bps OR NEW.tax_location_code IS NOT OLD.tax_location_code
BEGIN
  SELECT RAISE(ABORT, 'sales tax is fixed when the order is made');
END;

CREATE TRIGGER basket_order_lines_tax_fixed BEFORE UPDATE OF tax_cents, tax_rate_bps, tax_location_code ON basket_order_lines
FOR EACH ROW
WHEN NEW.tax_cents IS NOT OLD.tax_cents OR NEW.tax_rate_bps IS NOT OLD.tax_rate_bps OR NEW.tax_location_code IS NOT OLD.tax_location_code
BEGIN
  SELECT RAISE(ABORT, 'sales tax is fixed when the order is made');
END;
