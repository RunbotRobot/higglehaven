import { describe, expect, it } from 'vitest';
import { farClothColor, farLookOf, FAR_LOOKS } from './farPeopleLook.js';
import { AVATAR_BODY_COLOR, ASSISTANT_SHIRT_COLOR, FAR_OWN_AVATAR_CLOTH_COLOR, AVATAR_SKIN_COLOR, AVATAR_HAIR_COLOR } from './avatarColors.js';

describe('what a far person is drawn as (#5782)', () => {
  it('wears the default body\'s own blue unless the far ring says otherwise, so nobody changes colour as they come near', () => {
    expect(farClothColor(null)).toBe(AVATAR_BODY_COLOR);
    expect(farClothColor(undefined)).toBe(AVATAR_BODY_COLOR);
    expect(farClothColor('something new')).toBe(AVATAR_BODY_COLOR);
    expect(AVATAR_BODY_COLOR).toBe(0x5b8dc9);
  });
  it('an assistant wears her shirt, and someone in an avatar of their own is not drawn in the default blue', () => {
    expect(farClothColor('assistant')).toBe(ASSISTANT_SHIRT_COLOR);
    expect(farClothColor('own')).toBe(FAR_OWN_AVATAR_CLOTH_COLOR);
    expect(new Set([AVATAR_BODY_COLOR, ASSISTANT_SHIRT_COLOR, FAR_OWN_AVATAR_CLOTH_COLOR, AVATAR_SKIN_COLOR, AVATAR_HAIR_COLOR]).size).toBe(5);
  });
  it('keeps only the looks it can draw', () => {
    expect(FAR_LOOKS.map(farLookOf)).toEqual(FAR_LOOKS);
    for (const value of [null, undefined, '', 'Assistant', 7, {}]) expect(farLookOf(value)).toBeNull();
  });
});
