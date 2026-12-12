-- #5286 (owner, 2026-12-11): a seller's own photos are kept with a product so shoppers can tell a generator's flaw in the
-- model from a real defect. One row per photo, in the seller's order (position 0 is first). The image itself is a JPEG, PNG or
-- WebP in the MODELS bucket under photos/<sha256>.<ext>, served by GET /uploads/:key; the row only records where it is.
-- Deleting a product outright removes its photos (ON DELETE CASCADE); a delisted product keeps them but the list route
-- answers nothing for a product the viewer cannot see.
CREATE TABLE product_photos (
  photo_id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES catalog_templates(template_id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  image_url TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_product_photos_template ON product_photos (template_id, position);
