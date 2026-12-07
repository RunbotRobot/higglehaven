// #5027 leaf 6: a first guess at standing an upload up. A rigged avatar or animation that lies on its back is always a defect (a cart or a
// rug lying long is not), so the guess is made only for those two categories. The model's box is read as the world will draw it (width x,
// depth y, height z, after the loader's Y-up to Z-up correction); a model much longer along depth than it is high or wide is lying down,
// and the usual cause is a Z-up export, which leaves its up along -y, so the stand-up turn is -90 degrees about x (stored as 3pi/2 so the
// wizard's Turn cycle in src/sell/orientationStep.js continues from it). Only a guess: the seller sees it on the preview and turns it again.
const LONG = 2;
export const STAND_UP_ROTATION_X = (Math.PI * 3) / 2;

export function standUpGuess(dimensions, { avatar = false, animation = false } = {}) {
  if (!avatar && !animation) return null;
  const { width, depth, height } = dimensions || {};
  if (![width, depth, height].every((n) => Number.isFinite(n) && n > 0)) return null;
  if (depth < LONG * height || depth < LONG * width) return null;
  return { rotationX: STAND_UP_ROTATION_X, rotationY: 0, rotationZ: 0 };
}
