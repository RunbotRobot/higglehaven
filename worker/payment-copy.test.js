// #5142: the checkout sentences say the discount in dollars, name it as the card companies' charge, and never read as a fee, a favour or a
// surcharge. A source scan keeps stale wording ("processing included", "convenience fee") out of every file a person reads.
import { describe, expect, it } from 'vitest';
import { bankSavingLine, bankPayLine, cardPayLine, commissionShareLine, sellerReceivesLine, stockHeldForBankLine, stockHeldForBankHint, BANK_RETURNED_SALE_SENTENCE, BANK_RETURNED_SALE_STATUS } from '../shared/payment-copy.js';
import indexHtml from '../index.html?raw';
import aboutHtml from '../public/about.html?raw';
import checkoutSource from '../src/shop/productCheckout.js?raw';

describe('the bank line', () => {
  it('states the lower total and the saving in dollars and names it as the card companies\' charge', () => {
    expect(bankPayLine(941, 59)).toBe('Pay by bank: $9.41. You save $0.59, which is what the card companies charge on this payment.');
  });
  it('never calls the saving a favour, a deal or a fee', () => {
    const line = bankPayLine(100, 4);
    for (const word of ['favor', 'favour', 'free', 'discount', 'surcharge', 'fee']) expect(line.toLowerCase(), word).not.toContain(word);
  });
});

describe('the card line', () => {
  it('shows no fee, no breakdown and no figure', () => {
    expect(cardPayLine()).toBe('Pay by card');
    expect(cardPayLine()).not.toMatch(/\$|%|fee|includes/i);
  });
});

describe('the shares line', () => {
  it('tells the three shares as equal partners, never as a percentage with processing included', () => {
    const line = commissionShareLine(3);
    expect(line).toContain('three equal partners');
    expect(line).not.toMatch(/processing included|included/i);
  });
});

describe('what a seller is told they receive (#5142)', () => {
  const line = sellerReceivesLine({ priceCents: 1000, cardChargeCents: 59, netPriceCents: 941, commissionPercent: 3, receiveCents: 913 });
  it('gives the figure first, names the card companies\' charge as theirs, and tells the commission as three equal partners', () => {
    expect(line).toBe('You receive $9.13 when this is bought on its own at $10.00. The card companies\' charge on that payment is $0.59, which a shopper who pays by bank does not pay. Of the other $9.41, 3% goes to three equal partners: the builder whose lándlet it came from, higglehaven, and the bank that moves the money.');
  });
  it('never calls anything a fee, never says "included", and says product-free plain words', () => {
    expect(line).not.toMatch(/\bfee\b|included|surcharge|\bitem\b|\bland\b/i);
  });
});

describe('the words a person reads', () => {
  it('carry no stale payment wording', () => {
    for (const [name, text] of [['index.html', indexHtml], ['about.html', aboutHtml], ['productCheckout.js', checkoutSource]]) {
      expect(text, name).not.toMatch(/processing included|convenience fee|card surcharge|credit card fee/i);
    }
  });
});

// #5142: what a seller reads about a bank payment. A provider's words, and the words "fee" and "dispute", stay out of it.
describe('the seller\'s words about a bank payment (#5142)', () => {
  it('says stock is held, not sold, in the singular and the plural', () => {
    expect(stockHeldForBankLine(2, 1)).toBe('2 in stock. 1 more is held for a bank payment on its way.');
    expect(stockHeldForBankLine(2, 2)).toBe('2 in stock. 2 more are held for a bank payment on its way.');
    expect(stockHeldForBankLine(0, 1)).toBe('None in stock. 1 is held for a bank payment on its way.');
    expect(stockHeldForBankLine(0, 3)).toBe('None in stock. 3 are held for a bank payment on its way.');
    expect(stockHeldForBankHint(1)).toBe('1 held for a bank payment is not counted in this number. It comes back if the payment does not arrive.');
    expect(stockHeldForBankHint(2)).toBe('2 held for bank payments are not counted in this number. They come back if the payment does not arrive.');
  });
  it('never uses a provider\'s word or an internal one', () => {
    for (const text of [stockHeldForBankLine(0, 1), stockHeldForBankHint(2), BANK_RETURNED_SALE_SENTENCE, BANK_RETURNED_SALE_STATUS]) {
      expect(text).not.toMatch(/stripe|ACH|dispute|chargeback|hold\b|item|fee/i);
    }
  });
});

describe('the bank saving under the price model (#5813)', () => {
  it('names the saving as the part of the card companies\' charge that a card adds, in dollars, never as a favour', () => {
    expect(bankSavingLine(70, { priceModel: true })).toBe('You save $0.70, the part of the card companies\' charge that a card adds to this payment.');
    expect(bankPayLine(2000, 70, { priceModel: true })).toBe('Pay by bank: $20.00. You save $0.70, the part of the card companies\' charge that a card adds to this payment.');
  });
  it('keeps the old words with the model off', () => {
    expect(bankSavingLine(59)).toBe('You save $0.59, which is what the card companies charge on this payment.');
    expect(bankPayLine(941, 59, { priceModel: false })).toBe('Pay by bank: $9.41. You save $0.59, which is what the card companies charge on this payment.');
  });
});
