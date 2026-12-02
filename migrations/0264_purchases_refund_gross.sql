-- #4997: the gross a refund took from a purchase (its price plus the shipping the remaining items no longer need).
-- NULL on a purchase never refunded, and on one refunded before this column (read as the whole total, as before).
-- A basket line refunded under rule (c) can leave the seller part of its total (the shipping the other item still
-- needs); the yearly gross reads total minus this for a refunded line.
ALTER TABLE purchases ADD COLUMN refund_gross_cents INTEGER;
