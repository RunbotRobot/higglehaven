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

// Mean absolute difference between two equal-length greyscale thumbnails (0..255 each).
export function meanAbsDiff(a, b) {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  return sum / n;
}

// Below this mean difference (out of 255) two views are the same picture: the camera did not move between them.
export const SAME_VIEW_DIFF = 3;

// Which pairs of views are the same picture. Returns the labels of the views that look like an earlier one, so the message can name them.
export function repeatedViews(thumbs) {
  const repeated = [];
  for (let j = 1; j < thumbs.length; j++) {
    for (let i = 0; i < j; i++) {
      if (meanAbsDiff(thumbs[i], thumbs[j]) < SAME_VIEW_DIFF) {
        repeated.push(VIDEO_VIEWS[j]?.label ?? String(j));
        break;
      }
    }
  }
  return repeated;
}

// The sentence for a problem found before anything is sent; null when the four views are fine.
export function viewsProblem({ durationSeconds, thumbs }) {
  if (!Number.isFinite(durationSeconds) || durationSeconds < MIN_VIDEO_SECONDS) {
    return 'This video is too short to hold four different views. Record one steady lap all the way round the product.';
  }
  const repeated = repeatedViews(thumbs);
  if (repeated.length === 3) {
    return 'All four views look the same, so the camera did not move. Record one steady lap all the way round the product.';
  }
  if (repeated.length > 0) {
    return `The ${repeated.join(' and ')} view${repeated.length > 1 ? 's look' : ' looks'} the same as another. Drag the sliders until each view shows a different side.`;
  }
  return null;
}
