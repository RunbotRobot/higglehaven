// #5782: what a far person is drawn as, from the one word the far ring gives about them (worker/lib/far-presence.js): 'assistant' for an
// assistant on shift, 'own' for someone wearing an avatar of their own, nothing for the default body. Pure, so it is tested without a scene.
import { AVATAR_BODY_COLOR, ASSISTANT_SHIRT_COLOR, FAR_OWN_AVATAR_CLOTH_COLOR } from './avatarColors.js';

export const FAR_LOOKS = ['assistant', 'own'];

// The word as the page keeps it: one of FAR_LOOKS, or null (the default body) for anything else the server might send.
export function farLookOf(value) {
  return FAR_LOOKS.includes(value) ? value : null;
}

// The colour of a far person's arms and legs. An assistant wears her shirt over the default body (src/shop/assistantAvatar.js: the shirt
// covers the torso), so from far off she is a cream top over the default body's own colour, as she is near (#6024: she was cream all
// over, and changed as the near ring took over).
export function farLimbColor(look) {
  return look === 'own' ? FAR_OWN_AVATAR_CLOTH_COLOR : AVATAR_BODY_COLOR;
}

// The colour of a far person's top (the torso).
export function farClothColor(look) {
  if (look === 'assistant') return ASSISTANT_SHIRT_COLOR;
  if (look === 'own') return FAR_OWN_AVATAR_CLOTH_COLOR;
  return AVATAR_BODY_COLOR;
}

// #5782 (leaf d): the far figure of a worn avatar, from the far ring's `figure` (worker/lib/far-presence.js). At most this many distinct files are held.
export const FAR_FIGURE_URLS_CAP = 4;

// What the page keeps of a figure the server named: { url, orientation } or null. Anything malformed is "no figure" (the neutral one).
export function farFigureOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { url, orientation } = raw;
  if (typeof url !== 'string' || !url.startsWith('/') || url.length > 300) return null;
  const angle = (value) => (Number.isFinite(value) ? value : 0);
  const turn = orientation && typeof orientation === 'object'
    ? { rotationX: angle(orientation.rotationX), rotationY: angle(orientation.rotationY), rotationZ: angle(orientation.rotationZ) }
    : null;
  return { url, orientation: turn };
}

// The files to hold for the people about to be drawn, nearest first as the list is: each distinct url once, at most `cap`.
export function chooseFigureUrls(people, cap = FAR_FIGURE_URLS_CAP) {
  const urls = [];
  for (const person of people) {
    const url = person?.figure?.url;
    if (url && !urls.includes(url)) urls.push(url);
    if (urls.length >= cap) break;
  }
  return urls;
}
