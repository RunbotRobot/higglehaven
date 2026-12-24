// #5677: the four views of a product can come from pictures the seller chose, not only from a video. DOM-free so it is unit tested;
// src/catalog/upload.js draws the panel. The server takes four stills either way (front, left, back, right), so the pictures lead to
// the same "check the four views" step a video does (one check screen, not two), and nothing is sent or spent until the seller confirms.
import { VIDEO_VIEWS, similarViewPairs } from './videoViews.js';

// The server refuses a still over this size (worker/lib/video-generation.js MAX_VIDEO_GENERATION_FRAME_BYTES); the pictures are drawn
// and re-encoded here before they are sent, so this only stops a file the browser could not be expected to read.
export const MAX_PICTURE_BYTES = 25 * 1024 * 1024;
export const MIN_PICTURES = VIDEO_VIEWS.length;

// What is wrong with the pictures a seller chose, in their terms, or null. Said where the choice is made.
export function picturesProblem(files) {
  const list = Array.from(files || []);
  if (list.length === 0) return null;
  const notPictures = list.filter((file) => !/^image\//.test(file.type || ''));
  if (notPictures.length > 0) return `${notPictures[0].name || 'One file'} is not a picture. Choose photographs (JPEG, PNG or WebP).`;
  const tooBig = list.find((file) => file.size > MAX_PICTURE_BYTES);
  if (tooBig) return `${tooBig.name || 'One picture'} is over the ${Math.round(MAX_PICTURE_BYTES / (1024 * 1024))} MB limit. Choose a smaller picture.`;
  if (list.length < MIN_PICTURES) return `Choose at least ${MIN_PICTURES} pictures, one for each side of the product. You chose ${list.length}.`;
  return null;
}

// Which chosen picture starts in each of the four slots: the first four in the order chosen, an empty slot (null) when fewer were chosen.
export function defaultPictureSlots(count, slots = VIDEO_VIEWS.length) {
  return Array.from({ length: slots }, (_, i) => (i < count ? i : null));
}

// The one thing that stops the seller on the views step: a slot with no picture. Names the first empty one. null when all are filled.
export function emptySlotProblem(slotPictures) {
  const k = slotPictures.findIndex((index) => index === null || index === undefined);
  if (k === -1) return null;
  return `Choose a picture for the ${VIDEO_VIEWS[k].label} view.`;
}

// A warning, never a block (as for a video, #5413): which views look alike, and what to do in the seller's terms.
export function pictureViewsWarning({ thumbs }) {
  const pairs = similarViewPairs(thumbs);
  if (pairs.length === 0) return null;
  const name = (k) => VIDEO_VIEWS[k]?.label ?? String(k);
  const views = [...new Set(pairs.flat())];
  if (pairs.length === 3) {
    return { views, text: 'All four views look alike. If they really are different sides, carry on. If not, choose a different picture for each side.' };
  }
  const which = pairs.map(([i, j]) => `${name(i)} and ${name(j)}`).join(', and ');
  return { views, text: `The ${which} views look alike. If they really are different sides, carry on. If not, choose a different picture for that side.` };
}
