// #5807 (leaf 1 of #5795; the design, with every figure, is on #5795): the arithmetic of the price model the owner decided on
// 2026-12-26, in one place for the worker that will charge and for any page that will show a figure. Nothing reads this file yet:
// the model is built behind BANK_PRICE_MODEL_ENABLED (off), and until that switch exists and is on, shared/payment-price.js is
// what prices every payment. This file is kept apart from it so that leaf 1 changes no live figure.
//
// The model. Every product has a BANK PRICE. Everything is said and worked out from it:
//   - the seller is owed exactly 97% of it, however the shopper pays; the other 3% is three equal shares, the builder's,
//     higglehaven's, and processing;
//   - by bank the shopper pays the bank price, and the bank's cost comes out of the processing share;
//   - by card the shopper pays the CARD TOTAL: the least whole-cent amount that, after the card companies take their charge
//     (2.9% plus 30 cents a payment), still leaves 99% of the bank price, so the processing share goes toward that charge and
//     only the rest of it is added. $20.00 by bank is $20.70 by card;
//   - a payment is one charge, so a cart's card total is worked out once on the sum of its bank prices (one flat 30 cents).
//
// Every share is exact, in units (a millionth of a cent, the unit the builder's carry already uses, shared/money.js), and is
// never rounded per sale: over any number of sales at any price each party's total is its percentage to within a cent. A
// transfer to a seller is whole cents, so the part of a seller's share under a cent is carried to their next sale
// (sellerTransfer below), as the builder's is.
//
// Whole numbers throughout: cents and units, integer arithmetic only.
import { SHARE_UNITS_PER_CENT } from './money.js';
import { cardChargeCents } from './payment-price.js';

const U = SHARE_UNITS_PER_CENT;

// The four shares of a bank price, in hundredths of it. They add up to the whole price.
export const SHARE_PERCENT = Object.freeze({ seller: 97, builder: 1, platform: 1, processing: 1 });
// What a card payment must leave after the card companies' charge: every share but processing, which goes toward that charge.
const KEPT_AFTER_CARD_PERCENT = SHARE_PERCENT.seller + SHARE_PERCENT.builder + SHARE_PERCENT.platform;

// Stripe's rate for a bank debit: 0.8% of the payment, at most $5.00. (The card rate is in shared/payment-price.js.)
export const BANK_COST_RATE_PARTS = Object.freeze({ num: 8, den: 1000 });
export const BANK_COST_CAP_CENTS = 500;

const wholeCents = (value) => Number.isInteger(value) && value >= 0;
const requireCents = (value, name) => {
  if (!wholeCents(value)) throw new RangeError(`${name} must be a whole number of cents`);
  return value;
};

// What a card payment of `cardCents` leaves once the card companies have taken their charge.
const leftAfterCard = (cardCents) => cardCents - cardChargeCents(cardCents);
// Whether that covers what a bank price of `bankCents` needs (99% of it), compared without a fraction.
const covers = (cardCents, bankCents) => 100 * leftAfterCard(cardCents) >= KEPT_AFTER_CARD_PERCENT * bankCents;

// The card total for a payment whose bank prices add up to `bankCents`: the least whole-cent amount that covers it. Never
// short, and never falls as the bank price rises (what a card payment leaves never falls as the payment rises). What it
// leaves beyond the 99% is under one cent a payment. A free product is free by card too.
export function cardTotalCents(bankCents) {
  requireCents(bankCents, 'bankCents');
  if (bankCents === 0) return 0;
  // Start a little under the plain formula ((0.99 x bank + 30) / 0.971) and walk to the least amount that covers.
  let cents = Math.max(1, Math.floor(((KEPT_AFTER_CARD_PERCENT * bankCents + 3000) * 10) / 971) - 3);
  while (cents > 1 && covers(cents - 1, bankCents)) cents -= 1;
  while (!covers(cents, bankCents)) cents += 1;
  return cents;
}

// The least price in the world that has a bank price at all: the flat 30 cents means a card price under this leaves
// nothing for a bank price of even one cent.
export const LEAST_CARD_PRICE_CENTS = cardTotalCents(1);

// The bank price for a price typed in the world (what a card pays for the product alone): the greatest bank price whose
// card total is no more than what was typed. 0 for a free product, and 0 for a price under LEAST_CARD_PRICE_CENTS, which
// has no bank price (a caller refuses it; see hasBankPrice). The card total of the answer is the typed price or one cent
// under it.
export function bankPriceCents(cardCents) {
  requireCents(cardCents, 'cardCents');
  if (cardCents < LEAST_CARD_PRICE_CENTS) return 0;
  let cents = Math.floor((100 * leftAfterCard(cardCents)) / KEPT_AFTER_CARD_PERCENT);
  while (cents > 0 && cardTotalCents(cents) > cardCents) cents -= 1;
  while (cardTotalCents(cents + 1) <= cardCents) cents += 1;
  return cents;
}

// Whether a price typed in the world can be a product's price: free, or enough to leave a bank price of a cent or more.
export function hasBankPrice(cardCents) {
  return wholeCents(cardCents) && (cardCents === 0 || cardCents >= LEAST_CARD_PRICE_CENTS);
}

// Both prices of a product from the one its seller typed. `typed` is 'card' (the price in the world) or 'bank'; the typed
// one is kept exactly as typed, so it stays the round one, and the other follows from it.
export function pricesFromTyped(typed, cents) {
  requireCents(cents, 'cents');
  if (typed === 'bank') return { typed, bankCents: cents, cardCents: cardTotalCents(cents) };
  if (typed === 'card') {
    if (!hasBankPrice(cents)) throw new RangeError(`a price in the world is free or at least ${LEAST_CARD_PRICE_CENTS} cents`);
    return { typed, bankCents: bankPriceCents(cents), cardCents: cents };
  }
  throw new RangeError('typed must be card or bank');
}

// The exact shares of a bank price, in units. They add up to bankCents x SHARE_UNITS_PER_CENT exactly, always.
export function sharesOfBankPrice(bankCents) {
  requireCents(bankCents, 'bankCents');
  const percent = (bankCents * U) / 100; // U is a multiple of 100, so this is whole
  return {
    sellerUnits: percent * SHARE_PERCENT.seller,
    builderUnits: percent * SHARE_PERCENT.builder,
    platformUnits: percent * SHARE_PERCENT.platform,
    processingUnits: percent * SHARE_PERCENT.processing,
  };
}

// What the bank takes on a bank payment of `paidCents` (the bank prices plus any sales tax): the percentage rounded to the
// nearest cent, a half up, at most the cap.
export function bankCostCents(paidCents) {
  if (!wholeCents(paidCents) || paidCents === 0) return 0;
  const { num, den } = BANK_COST_RATE_PARTS;
  return Math.min(BANK_COST_CAP_CENTS, Math.floor((paidCents * num * 2 + den) / (den * 2)));
}

// One payment by card. `lines` is [{ bankCents, key }], each line's bank price (shipping inside it). The card total is worked
// out once on their sum, and what the card adds (the total less the bank prices) is split over the lines in proportion to each
// line's bank price: largest remainder, ties broken by the line's key, so the parts add up exactly and the order of a cart
// never decides who carries the odd cent (the same rule splitCardCharge uses for the live model).
// `chargedCents`: what the shopper is really charged when that is not the card total itself. One product bought alone is
// charged its price in the world, which for a price typed in the world can be one cent above its bank price's card total;
// it may never be below it.
// `alsoCollectedCents` (#5814, the tab): bank prices this payment collects that are no line of it, which is what a tab owes for
// products already bought. The card total is worked out once on the lines and that amount together (one payment, one flat 30
// cents), and all of what the card adds is split over the lines: the amount a shopper was told they owe on a tab does not
// change when it is collected. `bankTotalCents` and `cardTotalCents` in the answer are of the whole payment.
export function cardPayment(lines, { chargedCents, alsoCollectedCents = 0 } = {}) {
  const amounts = lines.map((line) => requireCents(line?.bankCents, 'bankCents'));
  const linesBankCents = amounts.reduce((sum, cents) => sum + cents, 0);
  const bankTotalCents = linesBankCents + requireCents(alsoCollectedCents, 'alsoCollectedCents');
  const leastCents = cardTotalCents(bankTotalCents);
  const cardCents = chargedCents === undefined ? leastCents : requireCents(chargedCents, 'chargedCents');
  if (cardCents < leastCents) throw new RangeError('a card payment may not be less than the card total of its bank prices');
  const addedCents = cardCents - bankTotalCents;
  if (linesBankCents === 0) {
    if (addedCents > 0 && alsoCollectedCents > 0) throw new RangeError('a payment that collects more than its own lines needs a line to carry what the card adds');
    return { bankTotalCents, cardTotalCents: cardCents, addedCents, cardChargeCents: cardChargeCents(cardCents), added: amounts.map(() => 0) };
  }
  const added = amounts.map((cents) => Math.floor((cents * addedCents) / linesBankCents));
  let left = addedCents - added.reduce((sum, cents) => sum + cents, 0);
  const byRemainder = amounts
    .map((cents, index) => ({ index, remainder: (cents * addedCents) % linesBankCents, key: String(lines[index].key ?? '') }))
    .filter((entry) => entry.remainder > 0)
    .sort((a, b) => b.remainder - a.remainder || (a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index));
  for (const entry of byRemainder) {
    if (left <= 0) break;
    added[entry.index] += 1;
    left -= 1;
  }
  return { bankTotalCents, cardTotalCents: cardCents, addedCents, cardChargeCents: cardChargeCents(cardCents), added };
}

// What is left on higglehaven's side of one card payment beyond the three payees' shares, in units: the charge, less what the
// card companies took (`chargeTakenCents`, by default the modelled charge on what the shopper paid for the products), less 99%
// of the bank prices. Zero or more with the modelled charge on the card total alone. It goes below zero when the real charge
// is higher than the model can know when the price is shown: a card from abroad, or the charge on sales tax paid with it.
export function leftOverOnCardUnits(bankTotalCents, cardCents, chargeTakenCents = cardChargeCents(cardCents)) {
  requireCents(bankTotalCents, 'bankTotalCents');
  requireCents(cardCents, 'cardCents');
  requireCents(chargeTakenCents, 'chargeTakenCents');
  return (cardCents - chargeTakenCents) * U - (bankTotalCents * U / 100) * KEPT_AFTER_CARD_PERCENT;
}

// The seller's transfer for one sale: whole cents now, the rest carried. `carryUnits` is the seller's carry before the sale
// (under one cent either way: a refund can take a carry below zero) and `shareUnits` this sale's exact share. Never sends
// more than has been earned so far, and never a negative amount.
export function sellerTransfer(carryUnits, shareUnits) {
  if (!Number.isInteger(carryUnits) || Math.abs(carryUnits) >= U) throw new RangeError('carryUnits must be a whole number of units under one cent');
  if (!Number.isInteger(shareUnits) || shareUnits < 0) throw new RangeError('shareUnits must be a whole, non-negative number of units');
  const total = carryUnits + shareUnits;
  const cents = Math.max(0, Math.floor(total / U));
  return { cents, carryUnits: total - cents * U };
}
