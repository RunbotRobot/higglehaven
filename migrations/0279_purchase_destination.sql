-- #5117 (Washington sales tax 9/9, part of #1402): where an order was sent, as a country and a state, kept for good. The owner needs sales
-- by destination state (count and dollars) to see when a state's threshold for collecting its tax is near, and an order's own address is
-- cleared after delivery (`shipping_address_cleared_at`, #4599), so by the time anyone asks there would be nothing to count. Only the
-- country and the state or region as typed on the order are kept here, never a street, name, city or ZIP: what the report needs and no more
-- ("personal data of a new kind is taken in only for the job it does"). A digital good has no address and leaves both NULL (the report
-- says how many orders have no destination recorded).
--
-- Filled by a trigger from the order's own address copy, so neither purchase writer changes and the buying path is untouched. The trigger
-- never lets a bad address stop a paid order: it runs only when the stored text is valid JSON (`json_valid` does not raise), and a missing
-- field, or one that is not text (a number or an object), simply leaves NULL. Orders already made are filled once here from whatever address they still hold; one whose address was already
-- cleared stays NULL.
ALTER TABLE purchases ADD COLUMN destination_country TEXT;
ALTER TABLE purchases ADD COLUMN destination_region TEXT;

UPDATE purchases
SET destination_country = CASE WHEN json_type(shipping_address_json, '$.country') = 'text' THEN NULLIF(trim(json_extract(shipping_address_json, '$.country')), '') END,
    destination_region = CASE WHEN json_type(shipping_address_json, '$.region') = 'text' THEN NULLIF(trim(json_extract(shipping_address_json, '$.region')), '') END
WHERE shipping_address_json IS NOT NULL AND json_valid(shipping_address_json);

CREATE TRIGGER IF NOT EXISTS purchases_destination_from_address
AFTER INSERT ON purchases
WHEN NEW.shipping_address_json IS NOT NULL AND json_valid(NEW.shipping_address_json)
BEGIN
  UPDATE purchases
  SET destination_country = CASE WHEN json_type(NEW.shipping_address_json, '$.country') = 'text' THEN NULLIF(trim(json_extract(NEW.shipping_address_json, '$.country')), '') END,
      destination_region = CASE WHEN json_type(NEW.shipping_address_json, '$.region') = 'text' THEN NULLIF(trim(json_extract(NEW.shipping_address_json, '$.region')), '') END
  WHERE purchase_id = NEW.purchase_id;
END;
