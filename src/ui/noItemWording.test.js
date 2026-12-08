import { describe, it, expect } from 'vitest';
import indexHtml from '../../index.html?raw';

// #5119 (owner, 2026-12-06): "let's refer only to 'products' from now on" in everything a person reads; "The word is lándlet"
// is guarded the same way. This reads the text a person can see (string literals in src/, and the visible text of the app page
// and the served pages) and fails when one of them says "item". Names in code (item, items, item-card, a loop variable) are
// not text a person reads, so a literal is only checked when it reads as a sentence: "item" next to another word.
// Not covered, on purpose: Worker API validation messages ("ids must contain at most 200 items"), which are for the caller of
// the API and name its fields; admin-only text; the design-direction mockups. A genuine exception goes in ALLOWED with its reason.
const sources = import.meta.glob(['../**/*.js', '!../**/*.test.js'], { query: '?raw', import: 'default', eager: true });
const pages = import.meta.glob('../../public/*.html', { query: '?raw', import: 'default', eager: true });

const ALLOWED = [
  { file: 'src/shop/lodSets.js', text: '#4189: set discovery failed; items are judged one by one until the layout changes', reason: 'a console.error for developers, never shown' },
];

const LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\\n]|\\.)*)`/g;
const WORD = /(^|[^A-Za-z0-9_.$-])items?(?![A-Za-z0-9_$-])/i;
// A literal reads as a sentence when it has a space and the word is not a property path or key (`item.x`, `items[]`, `${item}`).
function readsAsSentence(text) {
  const stripped = text.replace(/\$\{[^}]*\}/g, '').replace(/\b(?:items?)[.\[(]\w*/g, '');
  return /\s/.test(stripped.trim()) && WORD.test(stripped);
}

function offenders() {
  const found = [];
  for (const [path, source] of Object.entries(sources)) {
    const file = `src/${path.replace(/^\.\.\//, '')}`;
    for (const line of source.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      for (const match of line.matchAll(LITERAL)) {
        const text = match[1] ?? match[2] ?? match[3];
        if (readsAsSentence(text) && !ALLOWED.some((a) => a.file === file && a.text === text)) found.push(`${file}: ${text}`);
      }
    }
  }
  return found;
}

function visibleText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]*\b(?:aria-label|title|placeholder|alt)="([^"]*)"[^>]*>/gi, ' $1 ')
    .replace(/<[^>]*>/g, ' ');
}

describe('no "item" in what a person reads', () => {
  it('no string in src/ says item', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect(offenders()).toEqual([]);
  });
  it('the app page and the served pages say product, not item', () => {
    const all = { 'index.html': indexHtml, ...pages };
    for (const [path, html] of Object.entries(all)) {
      if (/\/admin-/.test(path)) continue; // admin-only pages are not customer-facing
      const words = visibleText(html).match(/\S+ \S*\bitems?\b\S* \S+/gi) ?? [];
      expect(words, path).toEqual([]);
    }
  });
  it('the check itself reads a sentence and ignores a name', () => {
    expect(readsAsSentence('Select at least 2 items')).toBe(true);
    expect(readsAsSentence('item-card')).toBe(false);
    expect(readsAsSentence('${item.name} is here')).toBe(false);
    expect(readsAsSentence('Pick a product')).toBe(false);
  });
});
