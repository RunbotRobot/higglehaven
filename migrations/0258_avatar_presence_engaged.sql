-- #4390 (docs/SPEC.md §2: sustained attention on an item gives nearby avatars a subtle "engaged"
-- signal): whether the reporting person has had a product's card open for a few seconds. One bit,
-- same shape as `afk` (migrations/0238): NOT NULL DEFAULT 0 so an older client that never reports it
-- reads as not engaged. WHICH product is deliberately never stored or carried: an onlooker learns
-- only "they are looking at something", which the avatar's own position and facing already allow.
ALTER TABLE avatar_presence ADD COLUMN engaged INTEGER NOT NULL DEFAULT 0;
