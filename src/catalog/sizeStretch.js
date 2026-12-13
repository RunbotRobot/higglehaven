// #5278: the size step normally holds a model's proportions (typing one side moves the other two). A generated model can come out
// the wrong shape (too tall for its base), and a uniform resize can make only one side right, so a seller may set each side
// separately. This turns the sizes they typed into what the file has to be stretched by. DOM-free so it is unit tested.
//
// Sizes are in the app's world axes: width (x), depth (y), height (z). The model file is Y-up and the app stands it up with a quarter
// turn about x (src/world/models.js), so the file's x is the width, its y is the height and its z is the depth.

const SAME = 0.005; // factors within half a percent of each other are one uniform resize, not a stretch

// -> a number when one factor does for every side (the uniform resize the file step always did), else { x, y, z } in the FILE's axes.
// Returns null when a size is not a usable positive number.
export function stretchFactors(original, wanted) {
  const w = wanted.width / original.width;
  const d = wanted.depth / original.depth;
  const h = wanted.height / original.height;
  if (![w, d, h].every((f) => Number.isFinite(f) && f > 0)) return null;
  const same = (a, b) => Math.abs(a - b) <= SAME * Math.max(a, b);
  if (same(w, d) && same(w, h)) return w;
  return { x: w, y: h, z: d };
}

// True when the three sides keep the model's own proportions, so the lock can stay on without anyone noticing.
export function keepsProportions(original, wanted) {
  return typeof stretchFactors(original, wanted) === 'number';
}
