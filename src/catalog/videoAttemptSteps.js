// #5398 (leaf of #5397): the steps of a model attempt that only the browser knows, noted by name so the owner can see where a first
// seller gets stuck ("monitor their experience for testing purposes"). An attempt starts when a seller picks a video and ends when the
// Add a product window closes or another video is picked. Each step is sent once per attempt; no free text, no video, no pixels, and
// nothing outside the Sell flow. A failure is ignored by the sender (src/api.js), so this is never in the way.
import { postVideoAttemptStep } from '../api.js';

let attemptKey = null;
let noted = new Set();

// 8 to 64 characters of a-z, 0-9 and "-" (the server's pattern): a UUID, lower case.
function newKey() {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`).toLowerCase();
}

// A video was picked: a new attempt.
export function beginVideoAttempt() {
  attemptKey = newKey();
  noted = new Set();
  noteVideoStep('video_chosen');
}

// The attempt is over (the window closed, or the seller went another way). Leaving before the job was sent is itself a step.
export function endVideoAttempt() {
  if (attemptKey !== null && !noted.has('sent') && noted.has('video_chosen')) noteVideoStep('left_before_sending');
  attemptKey = null;
  noted = new Set();
}

export function noteVideoStep(step, jobId) {
  if (attemptKey === null || noted.has(step)) return;
  noted.add(step);
  postVideoAttemptStep(attemptKey, step, jobId);
}
