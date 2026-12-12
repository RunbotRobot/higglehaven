-- #5139 (part of #5126; the design is on the issue): where "one price, with a discount for paying by bank" is stored.
--
-- total_cents keeps one meaning for every reader that moves money (payouts, refunds, earnings, the yearly gross): the
-- price the commission and every share are taken on. The card companies' charge sits beside it, the way tax will (#5112):
--
-- payment_method:       'card' or 'bank'. Every order from before this migration was a card (or no payment at all).
-- card_charge_cents:    what a card payment was charged on top of total_cents; it passes through to the card companies
--                       and no share is taken on it. 0 for a bank payment and for every order made with the switch off.
-- bank_discount_cents:  what a bank payment did not pay, against the price in the world. 0 for a card payment.
--
-- So: charged to the shopper = total_cents + card_charge_cents; the price in the world = total_cents + card_charge_cents
-- + bank_discount_cents; the seller receives total_cents - commission_cents exactly as before. On basket_orders the three
-- are the figures of the whole payment (its lines add up to them). Nothing writes a value other than the default while
-- PAYMENT_CHOICE_ENABLED is off, and existing rows are not rewritten.
ALTER TABLE purchases ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'card' CHECK (payment_method IN ('card', 'bank'));
ALTER TABLE purchases ADD COLUMN card_charge_cents INTEGER NOT NULL DEFAULT 0 CHECK (card_charge_cents >= 0);
ALTER TABLE purchases ADD COLUMN bank_discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (bank_discount_cents >= 0);
ALTER TABLE basket_order_lines ADD COLUMN card_charge_cents INTEGER NOT NULL DEFAULT 0 CHECK (card_charge_cents >= 0);
ALTER TABLE basket_order_lines ADD COLUMN bank_discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (bank_discount_cents >= 0);
ALTER TABLE basket_orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'card' CHECK (payment_method IN ('card', 'bank'));
ALTER TABLE basket_orders ADD COLUMN card_charge_cents INTEGER NOT NULL DEFAULT 0 CHECK (card_charge_cents >= 0);
ALTER TABLE basket_orders ADD COLUMN bank_discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (bank_discount_cents >= 0);
