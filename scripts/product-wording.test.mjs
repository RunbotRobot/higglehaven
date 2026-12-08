// #5119: in everything a person reads, the thing is a "product", never "item" (standing owner decision, 2026-12-06).
// This reads every string literal in the client (src/, tests excluded) and the visible text of index.html, and fails on a
// standalone "item"/"items". Names inside code are not the concern (a variable, a data attribute, an element id), only words
// a person can read, so a literal has to hold the word with spaces around it to count. Console messages are for developers,
// so lines that call console.* are skipped. Admin pages (public/admin-*.html) and the API's own developer errors under worker/
// are outside this guard on purpose: the owner and an API caller read those, not shoppers. A new match is either reworded
// ("product") or, if it is not customer-facing, added to ALLOWED below with its reason.
import { describe, it, expect } from 'vitest';
import indexHtml from '../index.html?raw';

// Vitest runs in the Workers runtime here (no fs), so the sources come in as raw text through Vite.
const SOURCES = import.meta.glob('../src/**/*.js', { query: '?raw', import: 'default', eager: true });
const WORD = /(^|[\s("'])([Ii]tems?)([\s.,;!?)"']|$)/;

// file -> reason. Keep this empty unless a literal truly is not read by a person.
const ALLOWED = new Map();

function literalsIn(line) {
  const found = [];
  const re = /(["'`])((?:(?!\1)[^\\]|\\.)*?)\1/g;
  let match;
  while ((match = re.exec(line))) found.push(match[2]);
  return found;
}

describe('customer-facing wording says product, never item (#5119)', () => {
  it('has no standalone item or items in a client string literal', () => {
    const offenders = [];
    for (const [file, text] of Object.entries(SOURCES)) {
      const rel = file.replace('../', '');
      if (rel.endsWith('.test.js') || ALLOWED.has(rel)) continue;
      text.split('\n').forEach((line, index) => {
        const trimmed = line.trim();
        if (/^(\/\/|\*|\/\*)/.test(trimmed) || /console\.(log|warn|error|debug|info)\(/.test(line)) return;
        for (const literal of literalsIn(line)) {
          if (/ /.test(literal) && WORD.test(literal)) offenders.push(`${rel}:${index + 1}: ${literal.slice(0, 80)}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('has no item or items in the words of index.html', () => {
    const html = indexHtml.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
    const offenders = [];
    for (const match of html.matchAll(/>([^<>]+)</g)) if (WORD.test(match[1])) offenders.push(match[1].trim().slice(0, 80));
    for (const match of html.matchAll(/(?:aria-label|title|placeholder|alt)="([^"]*)"/g)) if (WORD.test(match[1])) offenders.push(match[1].slice(0, 80));
    expect(offenders).toEqual([]);
  });
});
