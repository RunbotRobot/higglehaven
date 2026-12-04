// #5027 leaf 5: a product a seller has stood up (a model that was scanned lying
// down, given a quarter turn about X or Y) occupies the ground with its
// standing size, not the size it was authored in. The stored dimensions stay as
// authored; this reads them through the turn. Only exact quarter turns count
// (a small tilt is a correction and keeps the authored box, as the footprint
// has always done).
const QUARTER = Math.PI / 2;
const TOLERANCE_RAD = 0.02;

export function isQuarterTurn(angle) {
  if (!Number.isFinite(angle)) return false;
  const quarters = angle / QUARTER;
  const nearest = Math.round(quarters);
  return Math.abs(quarters - nearest) * QUARTER <= TOLERANCE_RAD && Math.abs(nearest) % 2 === 1;
}

// { width, depth, height } in the model's own axes + the instance's rotation
// about X and Y -> the same three numbers as they stand in the world.
export function standingDimensions({ width, depth, height }, rotationX = 0, rotationY = 0) {
  let w = width;
  let d = depth;
  let h = height;
  if (isQuarterTurn(rotationX)) [d, h] = [h, d];
  if (isQuarterTurn(rotationY)) [w, h] = [h, w];
  return { width: w, depth: d, height: h };
}
