// #5798: only the avatar tick makes an avatar, so the wizard's "What's actually delivered" list does not offer the avatar notice (picking it
// used to turn a product into an avatar with no way back). The key stays in the notice table so existing products still read their notice.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('the digital good notice lists', () => {
  it("the wizard's list has no avatar-model option, and the other three are still there", () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const select = html.slice(html.indexOf('id="upload-digital-good-disclaimer-select"'), html.indexOf('</select>', html.indexOf('id="upload-digital-good-disclaimer-select"')));
    expect(select).not.toContain('avatar-model');
    for (const key of ['gift-card', 'art-file', 'software-tool']) expect(select).toContain(`value="${key}"`);
  });
  it("My products' list skips it and hides the panel for an avatar or an animation", () => {
    const source = readFileSync(new URL('../sell/mode.js', import.meta.url), 'utf8');
    expect(source).toContain("if (key === 'avatar-model') continue;");
    expect(source).toContain("if (template.category === 'avatar' || template.category === 'animation') digitalGoodToggle.hidden = true;");
  });
});
