-- #4739: a real-money sale of an avatar or an animation was stored as a physical sale unless the seller had also ticked
-- "digital good" (is_digital_good came from the disclaimer alone), so its payout waited for a "Mark shipped" that has
-- nothing to ship. New sales are now stored right (worker/lib/shipping-address.js isDigitalGoodTemplate); this brings
-- the existing ones in line. product_kind is the order's own copy of the category (NULL on orders from before #3776,
-- which fall back to the template's category).
UPDATE purchases
   SET is_digital_good = 1
 WHERE is_digital_good = 0
   AND paid_out_at IS NULL
   AND (product_kind IN ('avatar', 'animation')
        OR (product_kind IS NULL AND template_id IN (SELECT template_id FROM catalog_templates WHERE category IN ('avatar', 'animation'))));
