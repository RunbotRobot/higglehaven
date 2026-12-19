// #5142: the checkout sentences say the discount in dollars, name it as the card companies' charge, and never read as a fee, a favour or a
// surcharge. A source scan keeps stale wording ("processing included", "convenience fee") out of every file a person reads.
import { describe, expect, it } from 'vitest';
import { bankPayLine, cardPayLine, commissionShareLine, sellerReceivesLine } from '../shared/payment-copy.js';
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
