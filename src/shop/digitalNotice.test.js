import { describe, expect, it } from 'vitest';
import { digitalNoticeText, CATEGORY_NOTICE_TEXT } from './digitalNotice.js';

const TEXTS = { 'gift-card': 'gift card text', 'avatar-model': 'avatar model text' };

describe('digitalNoticeText (#4803)', () => {
  it("uses the seller's chosen disclaimer when there is one, whatever the category", () => {
    expect(digitalNoticeText({ category: 'furniture', metadata: { digitalGoodDisclaimer: 'gift-card' } }, TEXTS)).toBe('gift card text');
    expect(digitalNoticeText({ category: 'avatar', metadata: { digitalGoodDisclaimer: 'avatar-model' } }, TEXTS)).toBe('avatar model text');
  });
  it('gives an avatar or an animation its own notice when the seller chose none', () => {
    expect(digitalNoticeText({ category: 'avatar', metadata: {} }, TEXTS)).toBe(CATEGORY_NOTICE_TEXT.avatar);
    expect(digitalNoticeText({ category: 'animation' }, TEXTS)).toBe(CATEGORY_NOTICE_TEXT.animation);
  });
  it('gives a physical product no notice, and never throws on a missing template', () => {
    expect(digitalNoticeText({ category: 'furniture', metadata: {} }, TEXTS)).toBeNull();
    expect(digitalNoticeText(undefined, TEXTS)).toBeNull();
  });
});
