// #5798: only the avatar tick makes an avatar, so the wizard's "What's actually delivered" list does not offer the avatar notice (picking it
// used to turn a product into an avatar with no way back). The key stays in the notice table so existing products still read their notice.
import { describe, expect, it } from 'vitest';
import html from '../../index.html?raw';
import source from '../sell/mode.js?raw';

describe('the digital good notice lists', () => {
  it("the wizard's list has no avatar-model option, and the other three are still there", () => {
    const select = html.slice(html.indexOf('id="upload-digital-good-disclaimer-select"'), html.indexOf('</select>', html.indexOf('id="upload-digital-good-disclaimer-select"')));
    expect(select).not.toContain('avatar-model');
    for (const key of ['gift-card', 'art-file', 'software-tool']) expect(select).toContain(`value="${key}"`);
  });
  it("My products' list skips it and hides the panel for an avatar or an animation", () => {
    expect(source).toContain("if (key === 'avatar-model') continue;");
    expect(source).toContain("if (template.category === 'avatar' || template.category === 'animation') digitalGoodToggle.hidden = true;");
  });
});
