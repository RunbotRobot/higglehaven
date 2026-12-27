// #5867 (owner, 2026-12-27): the first avatar made from a picture arrived at three feet tall, and the owner had to resize it to six. A model
// the engine makes has no real-world size (it comes out at whatever its rig was drawn at), so an avatar made from a picture is offered at a
// person's height, and the size step stays free to change it. The measured size stays what the file really is; only the numbers the seller
// is shown are scaled, so the ordinary size-change path (which rescales the file when the numbers differ) makes the model that tall.
export const AVATAR_PERSON_HEIGHT_M = 1.7;

// `dimensions` is { width, depth, height } in metres; the answer keeps the model's own proportions with its height at `heightM`.
// A model with no usable height is returned as it was.
export function scaledToPersonHeight(dimensions, heightM = AVATAR_PERSON_HEIGHT_M) {
  if (!dimensions || !(dimensions.height > 0) || !(heightM > 0)) return dimensions;
  const factor = heightM / dimensions.height;
  return { ...dimensions, width: dimensions.width * factor, depth: dimensions.depth * factor, height: heightM };
}
