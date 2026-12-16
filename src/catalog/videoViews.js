// #5269 leaf 5: the four views a seller's video is turned into, shown to them before a credit is spent. DOM-free so it is unit tested;
// src/catalog/upload.js draws the panel. The four slots are the provider's multi-view input (front, left, back, right); the default
// moments are the midpoints of four equal slices of the video (what was sent without asking before), so a careful single lap needs no
// adjusting, and the seller can scrub any one to the right moment in their video.

export const VIDEO_VIEWS = [
  { field: 'front', label: 'Front', hint: 'the side that faces you when you stand in front of it' },
  { field: 'left', label: 'Left', hint: 'its left side as you face its front' },
  { field: 'back', label: 'Back', hint: 'the side facing away from you' },
  { field: 'right', label: 'Right', hint: 'its right side as you face its front' },
];

// A video shorter than this cannot hold four different views of a walk round a product.
export const MIN_VIDEO_SECONDS = 1;

// The default moments (seconds): the midpoint of each equal slice, which skips the first and last instants (a half-raised phone, a hand
// entering or leaving the frame).
export function defaultViewTimes(durationSeconds, count = VIDEO_VIEWS.length) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  return Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * durationSeconds);
}

// A scrubber position (0..1) to a moment, kept off the very last frame (a seek to the exact end can return no picture).
export function timeAtFraction(fraction, durationSeconds) {
  const f = Math.min(1, Math.max(0, Number(fraction) || 0));
  return Math.min(f * durationSeconds, Math.max(0, durationSeconds - 0.05));
}

// Mean absolute difference between two equal-length thumbnails (0..255 per value). The thumbnails are colour (red, green, blue for each
// pixel, #5413): sides that differ in colour but not in brightness, which a greyscale copy cannot tell apart, still differ here.
export function meanAbsDiff(a, b) {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  return sum / n;
}

// Below this mean difference (out of 255) two views read as the same picture. A plain, evenly coloured product can really look the same
// from two sides, so this only ever warns (viewsWarning): it never stops the seller going on.
export const SAME_VIEW_DIFF = 3;
// The side of the small copy taken of each view: big enough that a label, a seam or a handle moves the figure.
export const VIEW_THUMB_SIDE = 32;

// Which views look like an earlier one, as [earlier, later] index pairs (each later view once, against the first earlier one it matches).
export function similarViewPairs(thumbs) {
  const pairs = [];
  for (let j = 1; j < thumbs.length; j++) {
    for (let i = 0; i < j; i++) {
      if (meanAbsDiff(thumbs[i], thumbs[j]) < SAME_VIEW_DIFF) {
        pairs.push([i, j]);
        break;
      }
    }
  }
  return pairs;
}

// Which pairs of views are the same picture. Returns the labels of the views that look like an earlier one.
export function repeatedViews(thumbs) {
  return similarViewPairs(thumbs).map(([, j]) => VIDEO_VIEWS[j]?.label ?? String(j));
}

// The one thing that still stops the seller: a video too short to hold four different views of a walk round a product. null when fine.
export function viewsProblem({ durationSeconds }) {
  if (!Number.isFinite(durationSeconds) || durationSeconds < MIN_VIDEO_SECONDS) {
    return 'This video is too short to hold four different views. Record one steady lap all the way round the product.';
  }
  return null;
}

// A warning, never a block (#5413): which views look alike, and what to do in the seller's terms. `views` are the indices to mark on
// screen. null when all four look different.
export function viewsWarning({ thumbs }) {
  const pairs = similarViewPairs(thumbs);
  if (pairs.length === 0) return null;
  const name = (k) => VIDEO_VIEWS[k]?.label ?? String(k);
  const views = [...new Set(pairs.flat())];
  if (pairs.length === 3) {
    return { views, text: 'All four views look alike. If you went all the way round, carry on. If the camera did not move, record one steady lap round the product.' };
  }
  const which = pairs.map(([i, j]) => `${name(i)} and ${name(j)}`).join(', and ');
  return { views, text: `The ${which} views look alike. If they really are different sides, carry on. If not, move a slider to a moment where a different side faces the camera.` };
}
