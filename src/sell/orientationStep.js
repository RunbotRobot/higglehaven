// #5027 (slice 2): a seller stands their product up with quarter turns. Each tap turns it a quarter about the left-right
// axis (the fix for a model that lies on its back); the angle is kept inside one full turn so repeated taps never grow
// past what the server accepts (worker/lib/catalog.js). Pure, so it is unit-tested without the page.
const QUARTER = Math.PI / 2;
const FULL = Math.PI * 2;

export function nextOrientation(metadata) {
  const current = metadata?.orientation && typeof metadata.orientation === 'object' ? metadata.orientation : {};
  const x = Number.isFinite(current.rotationX) ? current.rotationX : 0;
  // Four quarter turns come back to upright: land on exactly 0 instead of a float close to it.
  const turns = Math.round((x + QUARTER) / QUARTER) % 4;
  const rotationX = turns === 0 ? 0 : turns * QUARTER;
  return {
    rotationX,
    rotationY: Number.isFinite(current.rotationY) ? Math.max(-FULL, Math.min(FULL, current.rotationY)) : 0,
    rotationZ: Number.isFinite(current.rotationZ) ? Math.max(-FULL, Math.min(FULL, current.rotationZ)) : 0,
  };
}

// The metadata to send: PATCH replaces `metadata` wholesale, so everything else the product carries is kept.
export function metadataWithNextOrientation(metadata) {
  return { ...(metadata || {}), orientation: nextOrientation(metadata) };
}

// #5277: three angles from the rings, each kept inside one full turn (what the server accepts, worker/lib/catalog.js), a float that is
// only noise from the rotation maths landed on exactly 0.
export function saveableOrientation({ rotationX, rotationY, rotationZ } = {}) {
  const clean = (value) => {
    if (!Number.isFinite(value)) return 0;
    const clamped = Math.max(-FULL, Math.min(FULL, value));
    return Math.abs(clamped) < 1e-9 ? 0 : clamped;
  };
  return { rotationX: clean(rotationX), rotationY: clean(rotationY), rotationZ: clean(rotationZ) };
}
