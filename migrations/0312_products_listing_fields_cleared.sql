-- #5894: a seller's description, detail rows and shipping reach and amounts were written to the shared `products` row by the listing that
-- created it, and copied onto the next seller's listing by "Sell this too"; they also outlived a deleted listing. They belong to the
-- listing only (worker/lib/catalog.js LISTING_ONLY_METADATA_KEYS), so they are removed from every product. A listing keeps its own
-- metadata_json untouched. Nothing is recoverable from the product row afterwards, which is the point: it held another seller's words.
UPDATE products
SET metadata_json = json_remove(metadata_json, '$.description', '$.specs', '$.domesticOnly', '$.shippingZones', '$.shippingZoneCosts',
  '$.shippingZoneAdditionalCosts', '$.shippingUsRegionCosts', '$.shippingUsRegionAdditionalCosts')
WHERE json_valid(metadata_json);
