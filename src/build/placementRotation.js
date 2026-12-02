// #5027 (slice 4): how a new item stands when it is first placed. A seller can say how their product stands
// (`metadata.orientation`, three angles in radians, worker/lib/catalog.js); a builder placing it from the catalog gets
// those angles as the item's own rotation, once, here. After that the rotation belongs to the instance: it is saved with the
// item, and nothing applies the product's orientation again at draw time, so a seller changing it later touches no item
// already placed ("what a builder has already placed is the builder's").
// A copy that already carries a rotation (paste, duplicate, a bundle's members) keeps it: `overrides` with any rotation
// angle means "this is a copy", never a fresh placement from the catalog.
const ANGLES = ['rotationX', 'rotationY', 'rotationZ'];

export function placementRotation(template, overrides = {}) {
  const isCopy = ANGLES.some((key) => overrides[key] !== undefined);
  const stored = isCopy ? null : template?.metadata?.orientation;
  const out = {};
  for (const key of ANGLES) {
    const value = isCopy ? overrides[key] : stored?.[key];
    out[key] = Number.isFinite(value) ? value : 0;
  }
  return out;
}
