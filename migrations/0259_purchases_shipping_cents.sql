-- #4812 (shipping 6/8, slice 3b): what a buyer paid for shipping on an order, apart from `total_cents` (the goods), so the
-- commission, the builder's share and the reputation and cap sums keep reading the goods alone. Zero for every existing
-- order and for every order while the shipping-cost switch is off.
ALTER TABLE purchases ADD COLUMN shipping_cents INTEGER NOT NULL DEFAULT 0;
