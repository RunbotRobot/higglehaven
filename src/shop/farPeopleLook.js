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
