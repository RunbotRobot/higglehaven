-- #5135 (tab, settlement): the cart order made for a tab's lines, kept on the tab itself. A caller that loses the answer to "start settling" (a timeout
-- after the order was made) is handed the same order again instead of finding the tab stuck as charging; completing the tab checks this order is paid.
ALTER TABLE purchase_tabs ADD COLUMN basket_order_id TEXT;
