import { describe, expect, it } from 'vitest';
import handbook from '../docs/assistant-handbook.md?raw';
import { stockLimitMessage } from '../worker/stockLimit.js';
import { cardPayLine, bankPayLine, bankSavingLine, BANK_NAME_LABEL, BANK_CHOOSE_LABEL, bankAgreeLabel, bankBelowMinimumNote, paidByBankAmountText, PAID_BY_BANK } from '../shared/payment-copy.js';
import { CARD_LABEL, BANK_LABEL, BELOW_LEAST_MESSAGE, youReceiveLine } from '../src/catalog/twoPrices.js';
import { withBankPrice } from '../src/shop/cardPrice.js';
import { basketModelRows } from '../src/shop/basketQuote.js';
import { PLAYER_ERROR_COPY } from '../src/errorCopy.js';
import { earningsPayLine, earningsTakesLine, earningsConsentText, earningsPayLabel } from '../shared/spend-earnings-copy.js';
import { whatWasPaid } from '../src/shop/purchaseConfirmation.js';
import { parseHandbook, validateHandbook, controlMatches, looksCutOff, isHeadingSelector, NO_WORDS, SECTION_SEE, SECTION_WRONG } from './assistant-handbook-lib.mjs';

// #3615 (part of #3614): the handbook assistants answer from stays in its format.
// The format's rules live in scripts/assistant-handbook-lib.mjs; the walk against
// the real app is e2e/assistant-handbook-controls.test.mjs.
describe('docs/assistant-handbook.md', () => {
  const entries = parseHandbook(handbook);

  it('is in the format: question titles, steps, what you will see, what goes wrong, listed controls', () => {
    expect(validateHandbook(entries)).toEqual([]);
  });

  it('has the Build chapter with each task a builder asks about', () => {
    const titles = entries.filter((entry) => entry.chapter === 'Build').map((entry) => entry.title);
    for (const wanted of ['get my own', 'add a product', 'move a product', 'turn a product', 'remove a product', 'undo', 'several products', 'bundle', 'level', 'measure']) {
      expect(titles.some((title) => title.toLowerCase().includes(wanted)), wanted).toBe(true);
    }
  });

  // #5774 (part of #3614): the owner asked Juniper about paying by bank and she did not know. The handbook's payment steps quote the
  // sheet's words; they are checked against the one module the sheet draws them from (shared/payment-copy.js), so a change of
  // wording there fails here and the handbook is changed in the same pull request.
  it('quotes the payment sheet in the words the sheet uses', () => {
    expect(handbook).toContain(`"${cardPayLine()}"`);
    const bankRow = bankPayLine(941, 59);
    const bankStart = bankRow.slice(0, bankRow.indexOf(':'));
    expect(handbook).toContain(`row that starts "${bankStart}"`);
    const flat = handbook.replace(/\s+/g, ' '); // the handbook wraps its lines
    expect(flat).toContain(bankSavingLine(59).replace(/^You save \$[\d.]+, /, '').replace(/\.$/, ''));
    expect(handbook).toContain(`"${BANK_NAME_LABEL}"`);
    expect(handbook).toContain(`"${BANK_CHOOSE_LABEL}"`);
    expect(handbook).toContain(`"${bankAgreeLabel(941).replace(/ \$[\d.]+$/, '')}`);
  });

  // #5816 (leaf 10 of #5795): the price model changes words on the card, the cart, the sheet, the order and Sell's price boxes. The
  // handbook names each by what the person sees ("Where the row instead says ..."), so it is true with the model off and on; each
  // quote is checked against the module that draws it, as the payment sheet's are above.
  it('quotes the words of a bank price and a card price as the pages say them', () => {
    const flat = handbook.replace(/\s+/g, ' ');
    const money = (cents) => `$${(cents / 100).toFixed(2)}`;
    expect(flat).toContain(`"${withBankPrice('$20.70', { unitBankPriceCents: 2000 }, money)}"`);
    expect(flat).toContain(bankSavingLine(70, { priceModel: true }).replace(/^You save \$[\d.]+, /, '').replace(/\.$/, ''));
    expect(flat).toContain(`"${bankBelowMinimumNote(50)}"`);
    expect(flat).toContain(`"${PLAYER_ERROR_COPY.below_card_minimum}"`);
    const rows = basketModelRows({ payable: true, totals: { totalCents: 4109, oneChargeDiscountCents: 31, bankTotalCents: 4000 } }, money);
    expect(flat).toContain(`"${rows.discount.slice(0, rows.discount.indexOf(':'))}"`);
    expect(flat).toContain(`row starts "${rows.bank.replace(/ \$[\d.]+$/, '')}"`);
    expect(flat).toContain(`"${paidByBankAmountText('$20.00', 70, { priceModel: true })}"`);
    expect(flat).toContain(`"${PAID_BY_BANK}"`);
    expect(flat).toContain(`"${CARD_LABEL}"`);
    expect(flat).toContain(`"${BANK_LABEL}"`);
    expect(flat).toContain(`"${BELOW_LEAST_MESSAGE}"`);
    expect(youReceiveLine(2000).startsWith('You receive')).toBe(true);
    expect(flat).toContain('begins "You receive"');
  });

  it('quotes paying from earnings in the words the sheet, the confirmation and the refusals use', () => {
    const flat = handbook.replace(/\s+/g, ' ');
    expect(entries.map((entry) => entry.title)).toContain('How do I pay for something from my earnings as a seller?');
    expect(flat).toContain(earningsPayLine(2000, 3000));
    expect(flat).toContain(earningsTakesLine(2000, 3000));
    expect(flat).toContain(earningsConsentText().split(',')[0]);
    // The button: its first words and its last, whatever the amount between them.
    expect(earningsPayLabel(2000, { agreeing: true })).toMatch(/^Agree and pay .* from earnings$/);
    expect(earningsPayLabel(2000)).toMatch(/^Pay .* from earnings$/);
    expect(flat).toContain(whatWasPaid({ paid: { cents: 2000, fromEarnings: true }, money: (cents) => `$${(cents / 100).toFixed(2)}` }));
    for (const code of ['earnings_short', 'earnings_busy', 'earnings_unconfirmed']) expect(flat).toContain(PLAYER_ERROR_COPY[code]);
  });

  it('has an entry a person looking for a payment method finds by their own words', () => {
    const titles = entries.map((entry) => entry.title.toLowerCase());
    expect(titles.some((title) => title.includes('choose how to pay') && title.includes('payment method'))).toBe(true);
    expect(titles.some((title) => title.includes('pay by bank'))).toBe(true);
  });

  it('says how to keep it true when the interface changes', () => {
    expect(handbook).toContain('**When you change the interface:**');
    expect(handbook).toContain('e2e/assistant-handbook-controls.test.mjs');
  });
});

const entry = (overrides = '') => `# Handbook\n\n## Build\n\n### How do I do it?\n\n1. Tap "Go".\n\n${SECTION_SEE} it.\n\n${SECTION_WRONG}\n- Nothing.\n\n${overrides || '```controls build\n#go | Go\n```'}\n`;

describe('validateHandbook', () => {
  it('accepts a well-formed entry', () => {
    expect(validateHandbook(parseHandbook(entry()))).toEqual([]);
  });

  it('finds the controls with their mode, selector and words', () => {
    const [parsed] = parseHandbook(entry('```controls sell\n#a | Alpha\n.b[data-x="1"] | Beta words\n```'));
    expect(parsed.controls).toEqual([
      { selector: '#a', words: 'Alpha', mode: 'sell', line: expect.any(Number) },
      { selector: '.b[data-x="1"]', words: 'Beta words', mode: 'sell', line: expect.any(Number) },
    ]);
  });

  it('refuses a title that is not a question, an entry with no steps or no sections', () => {
    const text = '## Build\n\n### Do the thing\n\nNothing here.\n\n```controls build\n#go | Go\n```\n';
    const problems = validateHandbook(parseHandbook(text)).join('\n');
    expect(problems).toContain('question mark');
    expect(problems).toContain('no numbered steps');
    expect(problems).toContain(SECTION_SEE);
    expect(problems).toContain(SECTION_WRONG);
  });

  it('refuses an entry with no controls, a bad mode, or words its steps never name', () => {
    expect(validateHandbook(parseHandbook(entry('')).map((e) => ({ ...e, controls: [], controlBlocks: 0 }))).join('\n')).toContain('lists no controls');
    expect(validateHandbook(parseHandbook(entry('```controls moon\n#go | Go\n```'))).join('\n')).toContain('mode "moon"');
    expect(validateHandbook(parseHandbook(entry('```controls build\n#go | Stop\n```'))).join('\n')).toContain('never name "Stop"');
    expect(validateHandbook(parseHandbook(entry('```controls build\n#go\n```'))).join('\n')).toContain('no words after the bar');
  });

  it('refuses the unaccented word, internal words and issue numbers in what an assistant says', () => {
    const bad = entry().replace('Tap "Go".', 'Tap "Go" on your land, see #123 or src/app.css.');
    const problems = validateHandbook(parseHandbook(bad)).join('\n');
    expect(problems).toContain('"land"');
    expect(problems).toContain('#123');
    expect(problems).toContain('src/');
    // The accented word is the right one.
    expect(validateHandbook(parseHandbook(entry().replace('Tap "Go".', 'Tap "Go" on your lándlet.')))).toEqual([]);
  });

  it('refuses two entries with the same title and an unclosed controls block', () => {
    expect(validateHandbook([...parseHandbook(entry()), ...parseHandbook(entry())]).join('\n')).toContain('two entries have this title');
    expect(() => parseHandbook('## Build\n\n### Q?\n\n```controls build\n#go | Go\n')).toThrow('never closed');
  });
});

describe('a control with no words on it', () => {
  it('needs only to be on the page, and its entry need not name any words', () => {
    expect(validateHandbook(parseHandbook(entry(`\`\`\`controls shop\n#pad | ${NO_WORDS}\n\`\`\``)))).toEqual([]);
    expect(controlMatches({ exists: true, text: '' }, NO_WORDS)).toBe(true);
    expect(controlMatches({ exists: false }, NO_WORDS)).toBe(false);
  });
});

describe('controlMatches', () => {
  it('needs the element and the words on something a person reads, ignoring case and spacing', () => {
    expect(controlMatches({ exists: true, text: '+ Add   Item' }, 'add item')).toBe(true);
    expect(controlMatches({ exists: true, text: '', ariaLabel: 'Level up' }, 'Level up')).toBe(true);
    expect(controlMatches({ exists: true, placeholder: 'Search products' }, 'Search')).toBe(true);
    expect(controlMatches({ exists: true, text: 'Remove' }, 'Add Item')).toBe(false);
    expect(controlMatches({ exists: false }, 'Add Item')).toBe(false);
    expect(controlMatches(null, 'Add Item')).toBe(false);
  });
});

describe('a label cut short at an accented letter (#3734)', () => {
  it('is refused in the steps and in the controls list', () => {
    expect(looksCutOff('Claim a')).toBe(true);
    expect(looksCutOff('Claim a lándlet')).toBe(false);
    const cut = entry().replace('Tap "Go".', 'A sheet opens with the title "Claim a" and a map.');
    expect(validateHandbook(parseHandbook(cut)).join('\n')).toContain('look cut short');
    expect(looksCutOff('Log In')).toBe(false);
    expect(validateHandbook(parseHandbook(entry('```controls build\n#go | Claim a\n```'))).join('\n')).toContain('looks cut short');
  });
  it('a heading must be matched whole, so a cut title does not pass for the real one', () => {
    expect(isHeadingSelector('#claim-modal h2')).toBe(true);
    expect(isHeadingSelector('#claim-confirm-btn')).toBe(false);
    expect(controlMatches({ exists: true, text: 'Claim a lándlet' }, 'Claim a', { whole: true })).toBe(false);
    expect(controlMatches({ exists: true, text: 'Claim a lándlet' }, 'Claim a lándlet', { whole: true })).toBe(true);
  });

  // #4492: the stock refusals the handbook quotes are the app's own words, so a change of the limit shows up here.
  it('quotes the stock refusals exactly as the app says them', () => {
    expect(handbook).toContain(stockLimitMessage());
    expect(handbook).toContain(stockLimitMessage({ blankMeansNoLimit: true }));
  });
});
