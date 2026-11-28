// #4345: the one definition of the largest model file a seller can upload, read by the Worker (which refuses a file
// over it) and by the Add a product step (which says so before sending anything). A copy on each side could drift.
//
// 20MB is a generous ceiling above typical real-world model sizes (most uploads should land well under 2MB), not a
// target: it exists to reject an accidentally-huge raw photogrammetry export before it ever reaches R2.
export const MAX_MODEL_BYTES = 20 * 1024 * 1024;

// What a seller reads when a file is over it. The size is the file's own, after the browser has reduced it.
export function modelTooLargeMessage(sizeLabel, limitLabel) {
  return `This model is ${sizeLabel} after reducing it, over the ${limitLabel} limit. Try a simpler model, or fewer or smaller textures.`;
}

// Only .glb and .fbx files can be made into a product.
export function isUploadableModelName(name) {
  return /\.(glb|fbx)$/i.test(String(name || ''));
}

// #4702: the smallest and largest side a product may have, in metres. Before this a size of 1e9 m (or 1e-9 m) was
// accepted by the Confirm dimensions step, the resize panel and the Worker alike; a product wider than any lándlet
// can never be placed, and one a millimetre across cannot be seen or picked. The bounds are wide on purpose: the
// smallest real product is about 4 cm (a board) and the largest 100 m, so no real product is near either.
export const MIN_PRODUCT_SIDE_M = 0.001;
export const MAX_PRODUCT_SIDE_M = 1000;

// The sentence for a size outside the bounds, or null when it is fine. `axis` is a name a person reads ("width").
export function productSizeProblem(valueM, axis = 'size') {
  if (!Number.isFinite(valueM)) return null;
  if (valueM < MIN_PRODUCT_SIDE_M) return `The ${axis} must be at least ${MIN_PRODUCT_SIDE_M * 1000} mm.`;
  if (valueM > MAX_PRODUCT_SIDE_M) return `The ${axis} can be at most ${MAX_PRODUCT_SIDE_M.toLocaleString('en-US')} m.`;
  return null;
}

// The first problem among a product's three sides, or null; what the wizard and the resize panel say before anything
// is rescaled or sent.
export function dimensionsProblem(dimensions) {
  return productSizeProblem(dimensions.width, 'width')
    || productSizeProblem(dimensions.depth, 'depth')
    || productSizeProblem(dimensions.height, 'height');
}
