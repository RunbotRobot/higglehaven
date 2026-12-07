-- #5026 leaf b (owner, 2026-12-02: a builder "chooses font type, size, color, printing surface" for a sign): how the words
-- of a community sign are written on the item, per placed instance (like is_community_sign itself, any single placement
-- can differ). A small JSON object of ids (shared/sign-style.js: surface, lettering, size, colour), NULL while every
-- choice is the default, so no existing row changes and a sign nobody has styled stores nothing. The published snapshot
-- carries it too, so shoppers read the style the builder published; copying it into versions, saved layouts and archives
-- is the next slice.
ALTER TABLE placed_instances ADD COLUMN sign_style_json TEXT;
ALTER TABLE version_instances ADD COLUMN sign_style_json TEXT;
