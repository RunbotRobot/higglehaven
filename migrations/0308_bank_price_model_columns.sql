-- #5808 (leaf 2 of #5795; the owner's price model of 2026-12-26: a bank price and a card price, the seller a plain 97% of the bank price).
-- Only columns and a backfill. Nothing reads them yet and no price a shopper sees moves: every product keeps its price in the world
-- (price_cents) and is typed 'card'; the model itself is built behind BANK_PRICE_MODEL_ENABLED, which is off.
--
-- catalog_templates.bank_price_cents: the product's bank price, the figure every share is taken on. price_typed: which of the two prices the seller
--   typed ('card' = the price in the world, 'bank'); the typed one is kept exactly as typed and the other follows.
-- The bank price of a price typed in the world is exactly floor(100 * (what a card leaves after the card companies' charge) / 99), because a card
--   total covers a bank price when 100 * (card - charge) >= 99 * bank and what a card leaves never falls as the price rises: this is
--   bankPriceCents in shared/bank-price.js written in SQL (the charge is Stripe's 2.9% rounded to the nearest cent, a half up, plus 30 cents, never
--   more than the payment). worker/bank-price-sql.test.js runs both over every price from 0 to $600 and they agree. A price under 32 cents has no
--   bank price (0), as in the JavaScript. A product with no price (NULL) has none.
-- Two triggers keep the bank price in step with a price typed in the world from this moment, with the switch on or off, whichever save path
--   writes it: a product is never without one. A product typed 'bank' is left alone by them (its seller's price is the bank price, and the
--   save path that types it writes both prices in one statement).
--
-- purchases.seller_share_units / platform_share_units: the exact shares of a sale in units (a millionth of a cent), NULL on every sale made before the model
--   (which read as the amounts that sale was made with). purchases.seller_fraction_taken_units: what refunds have taken of the seller's under-a-cent part.
-- purchases.stripe_fee_cents: the fee Stripe really took on the payment, when it is known (NULL before and until then).
-- basket_order_lines.seller_share_units / platform_share_units: the same figures locked into a cart's line at checkout, like the builder's.
-- basket_orders.stripe_fee_cents: the fee Stripe really took on a cart's one payment, on the order, since the payment is one.
-- sellers.earnings_fraction_units: the seller's carry, the part of what they are owed that is under a cent (0 to one cent), kept like a builder's.
ALTER TABLE catalog_templates ADD COLUMN bank_price_cents INTEGER CHECK (bank_price_cents IS NULL OR bank_price_cents >= 0);
ALTER TABLE catalog_templates ADD COLUMN price_typed TEXT NOT NULL DEFAULT 'card' CHECK (price_typed IN ('card', 'bank'));
ALTER TABLE purchases ADD COLUMN seller_share_units INTEGER;
ALTER TABLE purchases ADD COLUMN platform_share_units INTEGER;
ALTER TABLE purchases ADD COLUMN seller_fraction_taken_units INTEGER NOT NULL DEFAULT 0 CHECK (seller_fraction_taken_units >= 0);
ALTER TABLE purchases ADD COLUMN stripe_fee_cents INTEGER CHECK (stripe_fee_cents IS NULL OR stripe_fee_cents >= 0);
ALTER TABLE basket_order_lines ADD COLUMN seller_share_units INTEGER;
ALTER TABLE basket_order_lines ADD COLUMN platform_share_units INTEGER;
ALTER TABLE basket_orders ADD COLUMN stripe_fee_cents INTEGER CHECK (stripe_fee_cents IS NULL OR stripe_fee_cents >= 0);
ALTER TABLE sellers ADD COLUMN earnings_fraction_units INTEGER NOT NULL DEFAULT 0 CHECK (earnings_fraction_units >= 0 AND earnings_fraction_units < 1000000);

UPDATE catalog_templates
   SET bank_price_cents = (100 * (price_cents - MIN(price_cents, ((price_cents * 58 + 1000) / 2000) + 30))) / 99
 WHERE price_cents IS NOT NULL AND price_typed = 'card';

CREATE TRIGGER catalog_templates_bank_price_insert
AFTER INSERT ON catalog_templates
WHEN NEW.price_cents IS NOT NULL AND NEW.price_typed = 'card'
BEGIN
  UPDATE catalog_templates
     SET bank_price_cents = (100 * (NEW.price_cents - MIN(NEW.price_cents, ((NEW.price_cents * 58 + 1000) / 2000) + 30))) / 99
   WHERE template_id = NEW.template_id;
END;

CREATE TRIGGER catalog_templates_bank_price_update
AFTER UPDATE OF price_cents ON catalog_templates
WHEN NEW.price_cents IS NOT NULL AND NEW.price_typed = 'card'
BEGIN
  UPDATE catalog_templates
     SET bank_price_cents = (100 * (NEW.price_cents - MIN(NEW.price_cents, ((NEW.price_cents * 58 + 1000) / 2000) + 30))) / 99
   WHERE template_id = NEW.template_id;
END;
