// #5164 note D (owner, 2026-12-10): a phone number field has to show (xxx) xxx-xxxx after the person leaves it, on every form. The business
// path of the payout form had been built after the person path; this keeps a later field from missing the shared control
// (src/ui/phoneField.js, attachPhoneFormat). Every place in the client that makes a phone field (a 'tel' input type) has to call
// attachPhoneFormat at least as many times as it asks for one, and index.html holds no hand-written tel input at all.
import { describe, it, expect } from 'vitest';
import indexHtml from '../index.html?raw';

const SOURCES = import.meta.glob('../src/**/*.js', { query: '?raw', import: 'default', eager: true });

describe('every phone field wears the shared phone format (#5164)', () => {
  it('has an attachPhoneFormat call for every phone field a client file asks for', () => {
    const offenders = [];
    for (const [file, text] of Object.entries(SOURCES)) {
      const rel = file.replace('../', '');
      if (rel.endsWith('.test.js') || rel === 'src/ui/phoneField.js') continue;
      const asked = (text.match(/['"]tel['"]/g) || []).length;
      if (asked === 0) continue;
      const wired = (text.match(/attachPhoneFormat\(/g) || []).length;
      if (wired < asked) offenders.push(`${rel}: ${asked} phone field(s) asked for, ${wired} attachPhoneFormat call(s)`);
    }
    expect(offenders).toEqual([]);
  });

  it('has no hand-written tel input in index.html', () => {
    expect(/type=["']tel["']/.test(indexHtml)).toBe(false);
  });
});
