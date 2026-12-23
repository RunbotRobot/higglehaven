-- #5601 (leaf of #5596, order threads): a notice can carry the id of the thing it opens, so a notice about a message on an order opens that
-- order's thread (the client reads `kind` for where a tap goes and `refId` for which one). Null for every notice that has nothing to name.
ALTER TABLE notifications ADD COLUMN ref_id TEXT;
