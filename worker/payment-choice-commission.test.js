import { describe, expect, it } from 'vitest';
import { computePurchaseAmounts, commissionRatesFor, paymentChoiceEnabled, paymentChoiceFor, applicationFeeWithTaxCents, LIVE_COMMISSION, THREE_SHARE_COMMISSION } from './lib/purchase-creation.js';
import { splitCardCharge } from '../shared/payment-price.js';

// #5139 (leaf 1 of #5126): the 3% commission in three equal shares, behind PAYMENT_CHOICE_ENABLED (off). With the switch off every
// amount is exactly what it was before; with it on the builder keeps 1%, higglehaven 1% and the bank 1% (so the platform's part of the
// commission is 2%) and the seller keeps 97%.
const template = (priceCents) => ({ price_cents: priceCents });

describe('the commission rates in force (#5139)', () => {
  it('are the live 2% and 50/50 unless PAYMENT_CHOICE_ENABLED is exactly "true"', () => {
    expect(paymentChoiceEnabled({})).toBe(false);
    expect(paymentChoiceEnabled(undefined)).toBe(false);
    expect(paymentChoiceEnabled({ PAYMENT_CHOICE_ENABLED: 'false' })).toBe(false);
    expect(paymentChoiceEnabled({ PAYMENT_CHOICE_ENABLED: '1' })).toBe(false);
    expect(commissionRatesFor({})).toBe(LIVE_COMMISSION);
    expect(commissionRatesFor({ PAYMENT_CHOICE_ENABLED: 'true' })).toBe(THREE_SHARE_COMMISSION);
  });

  it('leave every amount as it was when the argument is left out or the switch is off', () => {
    for (const cents of [1, 99, 333, 1000, 4999, 123457]) {
      const before = computePurchaseAmounts(template(cents), {}, null);
      const live = computePurchaseAmounts(template(cents), {}, null, null, commissionRatesFor({}));
      expect(live).toEqual(before);
      expect(before.commissionCents).toBe(Math.round(cents * 0.02));
    }
    const a = computePurchaseAmounts(template(1000), {}, null);
    expect([a.commissionCents, a.builderShareCents, a.platformShareCents]).toEqual([20, 10, 10]);
  });

  it('split 3% into a builder third and a platform two thirds when the switch is on', () => {
    const rates = commissionRatesFor({ PAYMENT_CHOICE_ENABLED: 'true' });
    const a = computePurchaseAmounts(template(1000), {}, null, null, rates);
    expect([a.commissionCents, a.builderShareCents, a.platformShareCents]).toEqual([30, 10, 20]);
    expect(a.totalCents - a.commissionCents).toBe(970); // the seller keeps 97%
    const b = computePurchaseAmounts(template(10000), { quantity: 3 }, null, null, rates);
    expect([b.totalCents, b.commissionCents, b.builderShareCents, b.platformShareCents]).toEqual([30000, 900, 300, 600]);
  });

  it('keep the builder at 1% (the refund haircut of 99% rests on it) and the parts adding up, at every size', () => {
    const rates = THREE_SHARE_COMMISSION;
    for (const cents of [50, 99, 100, 333, 1000, 1999, 5000, 123457, 987654]) {
      const a = computePurchaseAmounts(template(cents), {}, null, null, rates);
      expect(a.builderShareCents + a.platformShareCents).toBe(a.commissionCents);
      expect(Math.abs(a.builderShareCents - cents * 0.01)).toBeLessThanOrEqual(1);
      expect(Math.abs(a.commissionCents - cents * 0.03)).toBeLessThanOrEqual(0.5);
    }
  });
});

// #5139, what was left of the leaf: one function prices a card payment and a bank payment. The table is the one on the issue.
describe('one price, with a discount for paying by bank (#5139)', () => {
  const ON = { PAYMENT_CHOICE_ENABLED: 'true' };
  const priced = (cents, method, input = {}) => computePurchaseAmounts(template(cents), input, null, null, commissionRatesFor(ON), paymentChoiceFor(ON, method));

  it('gives no way of paying while the switch is off, so nothing can be priced by one before the owner says so', () => {
    expect(paymentChoiceFor({}, 'bank')).toBeNull();
    expect(paymentChoiceFor(undefined)).toBeNull();
    expect(paymentChoiceFor({ PAYMENT_CHOICE_ENABLED: 'false' }, 'card')).toBeNull();
    expect(paymentChoiceFor(ON)).toEqual({ method: 'card' });
    expect(paymentChoiceFor(ON, 'bank', 44)).toEqual({ method: 'bank', cardChargeCents: 44 });
    expect(() => paymentChoiceFor(ON, 'cash')).toThrow(/card or bank/);
  });

  it('changes nothing with the switch off: the new figures are the price, a card, nothing on top and nothing off', () => {
    for (const cents of [1, 50, 99, 1000, 4999, 123457]) {
      const off = computePurchaseAmounts(template(cents), {}, null, null, commissionRatesFor({}), paymentChoiceFor({}, 'bank'));
      const before = computePurchaseAmounts(template(cents), {}, null);
      expect(off).toEqual(before);
      expect(off.totalCents).toBe(cents);
      expect(off.chargeCents).toBe(cents);
      expect(off.listedCents).toBe(cents);
      expect([off.paymentMethod, off.cardChargeCents, off.bankDiscountCents]).toEqual(['card', 0, 0]);
      expect(off.applicationFeeCents).toBe(off.commissionCents);
      expect(off.sellerReceivesCents).toBe(cents - off.commissionCents);
    }
  });

  // price in the world, card charge, what a bank pays, commission, what the seller receives
  const TABLE = [
    [50, 31, 19, 1, 18],
    [100, 33, 67, 2, 65],
    [500, 45, 455, 14, 441],
    [1000, 59, 941, 28, 913],
    [5000, 175, 4825, 145, 4680],
    [10000, 320, 9680, 290, 9390],
  ];

  it('prices a card payment: the shopper pays the price in the world, and the shares are taken on it net of the card charge', () => {
    for (const [listed, charge, net, commission, seller] of TABLE) {
      const a = priced(listed, 'card');
      expect([a.listedCents, a.chargeCents, a.cardChargeCents, a.bankDiscountCents]).toEqual([listed, listed, charge, 0]);
      expect([a.totalCents, a.commissionCents, a.sellerReceivesCents]).toEqual([net, commission, seller]);
      expect(a.paymentMethod).toBe('card');
      expect(a.applicationFeeCents).toBe(commission + charge); // the platform keeps the commission and pays the charge on to Stripe
      expect(a.chargeCents - a.applicationFeeCents).toBe(seller); // what the destination charge transfers
    }
  });

  it('prices a bank payment: the shopper pays the charge less, and the seller receives exactly what a card sale gives them', () => {
    for (const [listed, charge, net, commission, seller] of TABLE) {
      const a = priced(listed, 'bank');
      const card = priced(listed, 'card');
      expect([a.listedCents, a.chargeCents, a.cardChargeCents, a.bankDiscountCents]).toEqual([listed, net, 0, charge]);
      expect([a.totalCents, a.commissionCents, a.sellerReceivesCents]).toEqual([net, commission, seller]);
      expect(a.applicationFeeCents).toBe(commission);
      expect(a.chargeCents - a.applicationFeeCents).toBe(seller);
      for (const key of ['totalCents', 'commissionCents', 'builderShareCents', 'builderShareUnits', 'platformShareCents', 'sellerReceivesCents']) {
        expect(a[key]).toBe(card[key]);
      }
    }
  });

  it('keeps the two shares adding up to the commission, with the builder at an exact third of it', () => {
    const a = priced(1000, 'card');
    expect(a.builderShareUnits).toBe(Math.floor((28 * 1_000_000) / 3));
    expect(a.builderShareCents + a.platformShareCents).toBe(a.commissionCents);
  });

  it('counts quantity and shipping in the price before the charge is taken off', () => {
    const a = priced(1000, 'bank', { quantity: 3 });
    expect([a.listedCents, a.bankDiscountCents, a.chargeCents, a.totalCents]).toEqual([3000, 117, 2883, 2883]);
    const shipped = computePurchaseAmounts(template(1000), {}, null, { enabled: true, fixedCents: 250 }, commissionRatesFor(ON), paymentChoiceFor(ON, 'card'));
    expect([shipped.listedCents, shipped.shippingCents, shipped.cardChargeCents, shipped.totalCents, shipped.chargeCents]).toEqual([1250, 250, 66, 1184, 1250]);
  });

  it('prices a cart line with its share of the payment\'s one charge, and the lines add up to the payment', () => {
    const prices = [1000, 1000, 333];
    const split = splitCardCharge(prices.map((listedCents, i) => ({ listedCents, key: `line-${i}` })));
    for (const method of ['card', 'bank']) {
      const lines = prices.map((cents, i) => computePurchaseAmounts(template(cents), {}, null, null, commissionRatesFor(ON), paymentChoiceFor(ON, method, split.shares[i])));
      const charged = lines.reduce((sum, line) => sum + line.chargeCents, 0);
      expect(charged).toBe(method === 'card' ? split.cardTotalCents : split.bankTotalCents);
      expect(lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(split.bankTotalCents);
    }
    // A $10.00 product keeps more for its seller in a cart than on its own, because the 30 cents is paid once.
    const alone = priced(1000, 'card');
    const inCart = computePurchaseAmounts(template(1000), {}, null, null, commissionRatesFor(ON), paymentChoiceFor(ON, 'card', split.shares[0]));
    expect(inCart.sellerReceivesCents).toBeGreaterThan(alone.sellerReceivesCents);
  });

  it('with sales tax as well, the fee sent to Stripe holds the commission, the card charge and the tax, and the seller\'s transfer does not move (#5113)', () => {
    const tax = { rateBps: 890, locationCode: 1726 };
    for (const method of ['card', 'bank']) {
      const plain = priced(1000, method);
      const taxed = computePurchaseAmounts(template(1000), {}, null, null, commissionRatesFor(ON), paymentChoiceFor(ON, method), tax);
      expect(taxed.taxCents).toBeGreaterThan(0);
      expect(taxed.chargeCents).toBe(plain.chargeCents + taxed.taxCents);
      expect(applicationFeeWithTaxCents(taxed)).toBe(taxed.commissionCents + taxed.cardChargeCents + taxed.taxCents);
      expect(taxed.chargeCents - applicationFeeWithTaxCents(taxed)).toBe(913); // what the seller is sent, as without tax
    }
  });

  it('a free product is free either way and carries no charge', () => {
    for (const method of ['card', 'bank']) {
      const a = priced(0, method);
      expect([a.chargeCents, a.totalCents, a.cardChargeCents, a.bankDiscountCents, a.commissionCents]).toEqual([0, 0, 0, 0, 0]);
    }
  });
});
