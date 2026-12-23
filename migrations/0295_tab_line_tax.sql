-- #5135 (tab, sales tax): a tab line keeps the sales tax it was sold with, worked out when the product went on the tab and locked like its
-- price: the tax in cents, the rate and the state's location code (the same three a purchase and a cart order line keep, #5112). At settlement
-- they go onto the cart order line the tab line becomes, so the order, its purchases, the receipt and the quarterly report read them as for any
-- taxed cart line. A tab's own amount_cents is what is owed in all, tax included, and is still 1 to 49 while the tab is open; a line's
-- amount_cents stays its price. 0 and NULL on every line until a Buy passes a rate (tabs are off while sales tax is on until that is built),
-- and on any line sold while sales tax was off.
ALTER TABLE purchase_tab_lines ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0);
ALTER TABLE purchase_tab_lines ADD COLUMN tax_rate_bps INTEGER;
ALTER TABLE purchase_tab_lines ADD COLUMN tax_location_code INTEGER;
