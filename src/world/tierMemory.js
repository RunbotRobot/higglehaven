// #6107 (direction 3, first slice): what a browser remembers between visits about the versions it builds itself.
// A product with no stored cheaper versions has them built in the viewer's browser from its full model, once a visit.
// For some models every rung of the middle version's ladder fails its likeness check (the Green Garbed Delivery Man:
// 1.5 s of the 2.6 s of work ended in "use the full model"). That answer is the same every time for the same file, so
// the browser keeps it, on this device only (localStorage), and the next visit goes straight to the far version.
// Only the failure is kept, never a built model: a hint that is lost or wrong costs one build, as today.
// Every read and write is guarded: with storage blocked the build simply runs as before.
import { MID_FRACTION_LADDER, MID_SLIDE_BORDER_LADDER, MID_TEXTURE_MAX_SIZE } from '../modelTiers.js';

export const TIER_MEMORY_KEY = 'higglehaven.tierMemory';
// Bump this when the likeness check (src/tierFidelity.js) or the simplifier changes what a rung can pass: a hint made
// under the old rules is then forgotten on its own. The rungs themselves are part of the stamp, so changing them does it.
export const TIER_MEMORY_RULES = 1;
export const TIER_MEMORY_MAX_MODELS = 64;

export function tierMemoryStamp() {
  return `${TIER_MEMORY_RULES}|${MID_FRACTION_LADDER.join(',')}|${MID_SLIDE_BORDER_LADDER.join(',')}|${MID_TEXTURE_MAX_SIZE}`;
}

function defaultStorage() {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function readNoMid(storage) {
  try {
    const stored = JSON.parse(storage.getItem(TIER_MEMORY_KEY) || 'null');
    if (!stored || stored.stamp !== tierMemoryStamp() || !Array.isArray(stored.noMid)) return [];
    return stored.noMid.filter((url) => typeof url === 'string');
  } catch { return []; }
}

// True when an earlier visit found that no rung of this model's middle version passes the check.
export function rememberedNoMid(modelUrl, storage = defaultStorage()) {
  if (!storage || !modelUrl) return false;
  return readNoMid(storage).includes(modelUrl);
}

export function rememberNoMid(modelUrl, storage = defaultStorage()) {
  try {
    if (!storage || !modelUrl) return;
    const urls = readNoMid(storage).filter((url) => url !== modelUrl);
    urls.push(modelUrl);
    storage.setItem(TIER_MEMORY_KEY, JSON.stringify({ stamp: tierMemoryStamp(), noMid: urls.slice(-TIER_MEMORY_MAX_MODELS) }));
  } catch { /* the hint just does not stick on this device */ }
}
