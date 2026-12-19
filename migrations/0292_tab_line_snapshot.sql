-- #5135 (tab, the buy slice): a tab line carries what a real purchase will need when its tab settles, because a tabbed purchase is deliberately
-- NOT a `purchases` row until then (about 98 queries read that table, and each would have to learn to skip an uncollected sale; see the design
-- addendum on the issue). At settlement the lines become one basket order (basket_order_lines has these same fields) paid by one charge.
-- Nothing reads these columns yet and no route writes them while TAB_PURCHASES_ENABLED is off. NULL on any line made before this existed (there
-- are none: nothing has written a line). A tab line is always one unit of a digital good, so there is no quantity or digital flag here.
ALTER TABLE purchase_tab_lines ADD COLUMN instance_id TEXT;
ALTER TABLE purchase_tab_lines ADD COLUMN template_id TEXT;
ALTER TABLE purchase_tab_lines ADD COLUMN buyer_builder_id TEXT;
ALTER TABLE purchase_tab_lines ADD COLUMN landlet_owner_builder_id TEXT;
ALTER TABLE purchase_tab_lines ADD COLUMN product_name TEXT;
ALTER TABLE purchase_tab_lines ADD COLUMN buyer_label TEXT;
ALTER TABLE purchase_tab_lines ADD COLUMN is_avatar_category INTEGER NOT NULL DEFAULT 0 CHECK (is_avatar_category IN (0, 1));
ALTER TABLE purchase_tab_lines ADD COLUMN is_animation_category INTEGER NOT NULL DEFAULT 0 CHECK (is_animation_category IN (0, 1));
