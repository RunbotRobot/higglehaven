import { describe, expect, it } from 'vitest';
import { fillSellerText, isCutShort, sellerTextOf, showFullDescription } from './sellerText.js';

// No browser here: small stand-ins for the elements and the document.
const fakeDoc = { createElement: (tag) => ({ tag, textContent: '' }) };
function els() {
  return {
    description: { textContent: '' },
    full: { textContent: '', hidden: true },
    specs: { children: [], hidden: true, replaceChildren(...nodes) { this.children = nodes; } },
    details: { hidden: true },
  };
}

describe("a seller's text on a card (#5258)", () => {
  it('reads a description and rows from a product, and nothing from one without', () => {
    expect(sellerTextOf({ metadata: { description: 'Oak.', specs: [{ label: 'Material', value: 'oak' }] } })).toEqual({ description: 'Oak.', specs: [{ label: 'Material', value: 'oak' }] });
    expect(sellerTextOf({ metadata: {} })).toEqual({ description: '', specs: [] });
    expect(sellerTextOf(null)).toEqual({ description: '', specs: [] });
  });

  it('fills the elements as text (a term and a value for each row), never as markup', () => {
    const e = els();
    const shown = fillSellerText(e, { metadata: { description: '<b>bold</b> https://example.com', specs: [{ label: '<i>L</i>', value: 'v' }] } }, fakeDoc);
    expect(shown).toBe(true);
    expect(e.details.hidden).toBe(false);
    expect(e.description.textContent).toBe('<b>bold</b> https://example.com');
    expect(e.full.textContent).toBe('<b>bold</b> https://example.com');
    expect(e.full.hidden).toBe(false);
    expect(e.specs.hidden).toBe(false);
    expect(e.specs.children.map((n) => [n.tag, n.textContent])).toEqual([['dt', '<i>L</i>'], ['dd', 'v']]);
  });

  it('hides the block when there is nothing, and a changed product replaces what was there', () => {
    const e = els();
    fillSellerText(e, { metadata: { description: 'A', specs: [{ label: 'x', value: 'y' }] } }, fakeDoc);
    expect(fillSellerText(e, { metadata: {} }, fakeDoc)).toBe(false);
    expect(e.details.hidden).toBe(true);
    expect(e.full.textContent).toBe('');
    expect(e.specs.children).toEqual([]);
  });

  it('says the whole description under More only when the face cut it short', () => {
    const short = els();
    fillSellerText(short, { metadata: { description: "It's a brick. Build with it!" } }, fakeDoc);
    // The face shows it whole: More does not say the same sentence again, and with no detail rows the block is gone.
    expect(showFullDescription(short, false)).toBe(false);
    expect(short.full.hidden).toBe(true);
    expect(short.details.hidden).toBe(true);
    expect(short.description.textContent).toBe("It's a brick. Build with it!"); // the face keeps it

    const long = els();
    fillSellerText(long, { metadata: { description: 'A long description. '.repeat(30), specs: [{ label: 'Material', value: 'clay' }] } }, fakeDoc);
    expect(showFullDescription(long, true)).toBe(true);
    expect(long.full.hidden).toBe(false);
    expect(long.details.hidden).toBe(false);

    // A short description with detail rows: the rows still show, the sentence is not repeated.
    const rows = els();
    fillSellerText(rows, { metadata: { description: 'Oak.', specs: [{ label: 'Material', value: 'oak' }] } }, fakeDoc);
    expect(showFullDescription(rows, false)).toBe(true);
    expect(rows.full.hidden).toBe(true);
    expect(rows.specs.hidden).toBe(false);
    expect(rows.details.hidden).toBe(false);

    // No description at all stays hidden whatever the face says.
    const none = els();
    fillSellerText(none, { metadata: {} }, fakeDoc);
    expect(showFullDescription(none, true)).toBe(false);
    expect(none.full.hidden).toBe(true);
  });

  it('knows a clamped line that dropped text from one that shows it all', () => {
    expect(isCutShort({ scrollHeight: 60, clientHeight: 36 })).toBe(true);
    expect(isCutShort({ scrollHeight: 36, clientHeight: 36 })).toBe(false);
    expect(isCutShort({ scrollHeight: 36.6, clientHeight: 36 })).toBe(false); // a fraction of a pixel is rounding, not text
    expect(isCutShort(null)).toBe(false);
  });
});
