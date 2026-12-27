-- #5258: an order keeps its own copy of the product's description and detail rows as they were when it was bought,
-- like its name (#3776): a later edit or removal of the product changes nothing the order says. NULL on every order
-- before this, and on a product with no description or detail rows.
ALTER TABLE purchases ADD COLUMN product_description TEXT;
ALTER TABLE purchases ADD COLUMN product_specs_json TEXT;
