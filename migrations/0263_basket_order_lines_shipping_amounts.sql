-- #4982 (shipping, under #4394): the per-item shipping amounts a basket line was charged with, kept on the order's own
-- snapshot beside the line's share (`shipping_cents`, 0260). A refund of one line returns the line's price plus the part of
-- the seller's shipping that the lines which remain no longer need ("after a refund the buyer has paid what the items they
-- kept would have cost on their own"), and that needs the first-item and each-additional amounts of every line of the
-- seller as they were charged, not the seller's current settings. NULL for every existing line and for every line while the
-- shipping-cost switch is off (a refund then falls back to the line's own total, exactly as before).
ALTER TABLE basket_order_lines ADD COLUMN shipping_first_cents INTEGER;
ALTER TABLE basket_order_lines ADD COLUMN shipping_additional_cents INTEGER;
