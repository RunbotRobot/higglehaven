import { describe, it, expect } from 'vitest';
import indexHtml from '../../index.html?raw';
import manifest from '../../public/manifest.webmanifest?raw';

// #5032 (owner, 2026-12-02): "remove 'dev' from user visibility, such as the title of the webpage, in preparation of
// going live." A development label in a title or the home-screen name is something a person reads.
const pages = import.meta.glob('../../public/*.html', { query: '?raw', import: 'default', eager: true });
const titleOf = (html) => /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';

describe('no development label in what a person reads', () => {
  it('the app page is titled higglehaven', () => {
    expect(titleOf(indexHtml)).toBe('higglehaven');
  });
  it('no served page title carries "dev"', () => {
    expect(Object.keys(pages).length).toBeGreaterThan(3);
    for (const [path, html] of Object.entries(pages)) expect(titleOf(html), path).not.toMatch(/\bdev(elopment)?\b/i);
  });
  it('the home-screen name and short name carry no "dev"', () => {
    const m = JSON.parse(manifest);
    expect(m.name).not.toMatch(/\bdev(elopment)?\b/i);
    expect(m.short_name).not.toMatch(/\bdev(elopment)?\b/i);
  });
  it('Build draws no camera readout panel', () => {
    expect(indexHtml).not.toContain('camera-debug');
  });
});
