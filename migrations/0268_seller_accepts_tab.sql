-- #5135 (tab leaf 3, the per-seller switch): a seller whose digital products may be bought on a tab when they cost under the card minimum.
-- On by default (the simple behaviour nobody has to opt into); a seller who turns it off gets the plain under-the-minimum sentence for
-- their products instead. "Where the cost of a simplification falls on one party, that party gets the choice": a tab that is never
-- charged costs the seller that sale. Nothing reads it yet; the Buy path that uses it is a later leaf, behind its own switch.
ALTER TABLE sellers ADD COLUMN accepts_tab INTEGER NOT NULL DEFAULT 1 CHECK (accepts_tab IN (0, 1));
