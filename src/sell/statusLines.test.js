// #4967: every saved and refusal line of a My products edit panel is announced. They are made by one helper that sets role="status" and
// aria-live; a new panel that goes back to a bare div would say nothing to a screen reader when a save is refused.
import { describe, it, expect } from 'vitest';
import source from './mode.js?raw';

describe('My products status lines', () => {
  it('builds no status line as a bare div', () => {
    expect(source).not.toMatch(/\w+Status = document\.createElement\('div'\)/);
  });
  it('the helper sets role and aria-live', () => {
    const helper = source.slice(source.indexOf('function sellerStatusLine'));
    expect(helper.slice(0, 400)).toContain("setAttribute('role', 'status')");
    expect(helper.slice(0, 400)).toContain("setAttribute('aria-live', 'polite')");
  });
  it('is used by the eight edit panels (#5258 added Edit description)', () => {
    const uses = source.match(/= sellerStatusLine\('seller-[a-z-]+-status'\)/g) || [];
    expect(uses).toHaveLength(8);
  });
});
