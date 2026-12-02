// #5028 (owner, 2026-12-02): Build's catalog opens in a random order, new each time it is opened, so every product
// gets the same chance of a first glance and nothing sits first because its name starts with an A. The catalogue is
// already whole in memory (fetchCatalog), so the order is made here, not by the server: a key per product from the
// product's id and a seed chosen when the picker opens. The key depends only on the id and the seed, so adding a
// product while the picker is open does not move the others, and the same seed always gives the same order.
// Nothing about a product (the fleet's own, a seller's age, sales, rating) enters the key.

// A fresh seed for one opening of the picker.
export function newShuffleSeed() {
  return Math.floor(Math.random() * 0x100000000) >>> 0;
}

// FNV-1a over the seed's four bytes and then the id, finished with a murmur-style mix so ids that differ only in
// their last characters still land far apart.
export function shuffleKey(templateId, seed) {
  let hash = 0x811c9dc5;
  for (let shift = 0; shift < 32; shift += 8) {
    hash ^= (seed >>> shift) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  }
  for (let i = 0; i < templateId.length; i += 1) {
    hash ^= templateId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

// The ids in the order this seed puts them; ties (the same key) fall back to the id so the order is total.
export function shuffledIds(templateIds, seed) {
  return templateIds
    .map((id) => ({ id, key: shuffleKey(id, seed) }))
    .sort((a, b) => a.key - b.key || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((entry) => entry.id);
}
