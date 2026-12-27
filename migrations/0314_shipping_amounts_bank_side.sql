-- #5817 (leaf 11 of #5795, the owner's price model of 2026-12-26). This migration belongs to the change that switches the model on
-- (BANK_PRICE_MODEL_ENABLED) and to no other: it must reach the live database in the same deploy as that switch.
--
-- Until the switch a seller's shipping amounts are card-side: the price a shopper sees is the product's price in the world plus the
-- amount, and that is what a card pays. Under the model they are bank-side: the amount is added to the product's bank price, the seller
-- receives 97% of the sum, and the price in the world is what a card pays for that sum. Read unchanged, every stored amount would make
-- its product dearer at the switch (a $1.83 product with $12.17 shipping would go from $14.00 to $14.24). So each stored amount is
-- converted once, here, so that what a shopper sees does not move:
--
--   an amount for the first product (a zone's, or a United States region's):
--       the bank price of (price in the world + amount), less the product's own bank price.
--     The bank price of that sum is then exactly what the model prices, and its card total is the old total or one cent under it
--     (shared/bank-price.js: cardTotalCents(bankPriceCents(c)) is c or c - 1). Where that difference is not above zero (a sum too
--     small to have a bank price) the amount is scaled instead: amount x 971 / 990, to the nearest cent.
--   an amount for each additional product: scaled, amount x 971 / 990 to the nearest cent (no flat 30 cents is charged again for a
--     further product, so the plain ratio of the two sides is the conversion), and never above the converted first amount it sits under.
--
-- BANK(c) below is bankPriceCents in SQL, the expression migration 0308 and its triggers use:
--   (100 * (c - MIN(c, ((c * 58 + 1000) / 2000) + 30))) / 99
-- worker/shipping-amounts-bank-side.test.js runs this file's own statements over a table of prices and amounts and holds each result to
-- the JavaScript.
--
-- Only products whose price was typed in the world are touched (price_typed = 'card'), which before the switch is every product: a bank
-- price cannot be typed while the model is off. Free amounts (0) stay 0. A value that is not a whole number of cents is left as it is.
-- What each product held before is kept in shipping_amounts_before_price_model, so the conversion can be undone exactly for any
-- product whose seller has not changed its shipping since (the way back is on #5817). A migration runs once, so this cannot run twice.

CREATE TABLE IF NOT EXISTS shipping_amounts_before_price_model (
  template_id TEXT PRIMARY KEY,
  metadata_json TEXT NOT NULL,
  price_cents INTEGER,
  bank_price_cents INTEGER,
  saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO shipping_amounts_before_price_model (template_id, metadata_json, price_cents, bank_price_cents)
SELECT template_id, metadata_json, price_cents, bank_price_cents
  FROM catalog_templates
 WHERE price_typed = 'card'
   AND CASE WHEN json_valid(metadata_json) THEN
         json_type(metadata_json, '$.shippingZoneCosts') = 'object' OR json_type(metadata_json, '$.shippingZoneAdditionalCosts') = 'object'
         OR json_type(metadata_json, '$.shippingUsRegionCosts') = 'object' OR json_type(metadata_json, '$.shippingUsRegionAdditionalCosts') = 'object'
       ELSE 0 END;

-- 1. Each zone's amount for the first product.
UPDATE catalog_templates
   SET metadata_json = json_set(metadata_json, '$.shippingZoneCosts', json((
     SELECT json_group_object(j.key, CASE
         WHEN j.type <> 'integer' OR j.value <= 0 THEN j.value
         WHEN (100 * ((COALESCE(catalog_templates.price_cents, 0) + j.value) - MIN(COALESCE(catalog_templates.price_cents, 0) + j.value, (((COALESCE(catalog_templates.price_cents, 0) + j.value) * 58 + 1000) / 2000) + 30))) / 99 - COALESCE(catalog_templates.bank_price_cents, 0) > 0
           THEN (100 * ((COALESCE(catalog_templates.price_cents, 0) + j.value) - MIN(COALESCE(catalog_templates.price_cents, 0) + j.value, (((COALESCE(catalog_templates.price_cents, 0) + j.value) * 58 + 1000) / 2000) + 30))) / 99 - COALESCE(catalog_templates.bank_price_cents, 0)
         ELSE (j.value * 971 + 495) / 990 END)
       FROM json_each(catalog_templates.metadata_json, '$.shippingZoneCosts') AS j)))
 WHERE price_typed = 'card'
   AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json, '$.shippingZoneCosts') = 'object' ELSE 0 END;

-- 2. Each United States region's amount for the first product, the same way.
UPDATE catalog_templates
   SET metadata_json = json_set(metadata_json, '$.shippingUsRegionCosts', json((
     SELECT json_group_object(j.key, CASE
         WHEN j.type <> 'integer' OR j.value <= 0 THEN j.value
         WHEN (100 * ((COALESCE(catalog_templates.price_cents, 0) + j.value) - MIN(COALESCE(catalog_templates.price_cents, 0) + j.value, (((COALESCE(catalog_templates.price_cents, 0) + j.value) * 58 + 1000) / 2000) + 30))) / 99 - COALESCE(catalog_templates.bank_price_cents, 0) > 0
           THEN (100 * ((COALESCE(catalog_templates.price_cents, 0) + j.value) - MIN(COALESCE(catalog_templates.price_cents, 0) + j.value, (((COALESCE(catalog_templates.price_cents, 0) + j.value) * 58 + 1000) / 2000) + 30))) / 99 - COALESCE(catalog_templates.bank_price_cents, 0)
         ELSE (j.value * 971 + 495) / 990 END)
       FROM json_each(catalog_templates.metadata_json, '$.shippingUsRegionCosts') AS j)))
 WHERE price_typed = 'card'
   AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json, '$.shippingUsRegionCosts') = 'object' ELSE 0 END;

-- 3. Each zone's amount for an additional product: scaled, and never above that zone's converted first amount (statement 1 has run).
UPDATE catalog_templates
   SET metadata_json = json_set(metadata_json, '$.shippingZoneAdditionalCosts', json((
     SELECT json_group_object(j.key, CASE
         WHEN j.type <> 'integer' OR j.value <= 0 THEN j.value
         WHEN json_type(catalog_templates.metadata_json, '$.shippingZoneCosts."' || j.key || '"') = 'integer'
           THEN MIN((j.value * 971 + 495) / 990, json_extract(catalog_templates.metadata_json, '$.shippingZoneCosts."' || j.key || '"'))
         ELSE (j.value * 971 + 495) / 990 END)
       FROM json_each(catalog_templates.metadata_json, '$.shippingZoneAdditionalCosts') AS j)))
 WHERE price_typed = 'card'
   AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json, '$.shippingZoneAdditionalCosts') = 'object' ELSE 0 END;

-- 4. Each United States region's amount for an additional product: scaled, and never above the converted first amount it sits under
-- (the region's own, or with none the United States zone's; statements 1 and 2 have run).
UPDATE catalog_templates
   SET metadata_json = json_set(metadata_json, '$.shippingUsRegionAdditionalCosts', json((
     SELECT json_group_object(j.key, CASE
         WHEN j.type <> 'integer' OR j.value <= 0 THEN j.value
         WHEN json_type(catalog_templates.metadata_json, '$.shippingUsRegionCosts."' || j.key || '"') = 'integer'
           THEN MIN((j.value * 971 + 495) / 990, json_extract(catalog_templates.metadata_json, '$.shippingUsRegionCosts."' || j.key || '"'))
         WHEN json_type(catalog_templates.metadata_json, '$.shippingZoneCosts.us') = 'integer'
           THEN MIN((j.value * 971 + 495) / 990, json_extract(catalog_templates.metadata_json, '$.shippingZoneCosts.us'))
         ELSE (j.value * 971 + 495) / 990 END)
       FROM json_each(catalog_templates.metadata_json, '$.shippingUsRegionAdditionalCosts') AS j)))
 WHERE price_typed = 'card'
   AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json, '$.shippingUsRegionAdditionalCosts') = 'object' ELSE 0 END;
