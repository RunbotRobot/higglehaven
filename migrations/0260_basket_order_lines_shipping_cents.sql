-- #4812 (shipping 6/8, slice 3d-2): the shipping a basket line was charged, kept on the order's own snapshot beside the
-- line's goods total (`total_cents`), so finalize, the per-seller transfers and a refund of one line all read the same
-- figure. Zero for every existing line and for every line while the shipping-cost switch is off.
ALTER TABLE basket_order_lines ADD COLUMN shipping_cents INTEGER NOT NULL DEFAULT 0;
