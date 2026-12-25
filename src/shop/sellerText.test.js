import { describe, expect, it } from 'vitest';
import { fillSellerText, sellerTextOf } from './sellerText.js';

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
});
