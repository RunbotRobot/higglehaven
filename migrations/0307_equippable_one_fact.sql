-- #5798: whether a product is an avatar is one fact. The card said "delivered as an equippable product" (the seller's notice,
-- metadata.digitalGoodDisclaimer = 'avatar-model') while the purchase granted ownership by category alone, so a product made from
-- pictures with that notice and category 'placeholder' sold and granted nothing. New saves are reconciled by worker/lib/equippable.js;
-- this puts right what exists. Order matters: the grants read the notice, so they run before the category changes.

-- 1. Orders that should have granted an avatar and did not: give their buyer the avatar (a refunded order grants nothing).
INSERT OR IGNORE INTO owned_avatars (builder_id, template_id, purchase_id)
SELECT p.buyer_builder_id, p.template_id, p.purchase_id
  FROM purchases p
  JOIN catalog_templates t ON t.template_id = p.template_id
 WHERE json_extract(t.metadata_json, '$.digitalGoodDisclaimer') = 'avatar-model'
   AND t.category NOT IN ('avatar', 'animation')
   AND p.buyer_builder_id IS NOT NULL
   AND p.refunded_at IS NULL;

INSERT OR IGNORE INTO owned_avatar_purchases (purchase_id, builder_id, template_id)
SELECT p.purchase_id, p.buyer_builder_id, p.template_id
  FROM purchases p
  JOIN catalog_templates t ON t.template_id = p.template_id
 WHERE json_extract(t.metadata_json, '$.digitalGoodDisclaimer') = 'avatar-model'
   AND t.category NOT IN ('avatar', 'animation')
   AND p.buyer_builder_id IS NOT NULL
   AND p.refunded_at IS NULL;

-- 2. The order's own copy of what it was.
UPDATE purchases
   SET product_kind = 'avatar'
 WHERE product_kind NOT IN ('avatar', 'animation')
   AND template_id IN (SELECT template_id FROM catalog_templates
                        WHERE json_extract(metadata_json, '$.digitalGoodDisclaimer') = 'avatar-model'
                          AND category NOT IN ('avatar', 'animation'));

-- 3. The avatar notice on an animation says the wrong thing; the animation's own notice shows without a key.
UPDATE catalog_templates
   SET metadata_json = json_remove(metadata_json, '$.digitalGoodDisclaimer')
 WHERE category = 'animation'
   AND json_extract(metadata_json, '$.digitalGoodDisclaimer') IS NOT NULL;

-- 4. The notice says avatar, so the product is an avatar.
UPDATE catalog_templates
   SET category = 'avatar'
 WHERE json_extract(metadata_json, '$.digitalGoodDisclaimer') = 'avatar-model'
   AND category NOT IN ('avatar', 'animation');

-- 5. An avatar carries only its own notice: any other key on one is dropped.
UPDATE catalog_templates
   SET metadata_json = json_remove(metadata_json, '$.digitalGoodDisclaimer')
 WHERE category = 'avatar'
   AND json_extract(metadata_json, '$.digitalGoodDisclaimer') IS NOT NULL
   AND json_extract(metadata_json, '$.digitalGoodDisclaimer') <> 'avatar-model';
