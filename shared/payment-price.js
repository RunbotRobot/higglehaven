// #5139 (part of #5126; the design is on the issue): the arithmetic of "one price, with a discount for paying by bank", in one place
// for the worker that charges and for any page that shows a figure, so a page cannot disagree with the charge. Nothing here reads a
// switch: the worker passes a way of paying only while PAYMENT_CHOICE_ENABLED is on (worker/lib/purchase-creation.js), and that
// switch is the owner's yes.
//
// The model. The price a seller types is the price in the world and what a card pays. The card companies' charge on a payment is
// Stripe's standard rate, 2.9% of the card total plus 30 cents, worked out on the whole payment (one product, or a cart once).
// Paying by bank takes exactly that off, so "you save $0.59, which is what the card companies charge on this payment" is true to
// the cent and none of the difference comes to higglehaven. The commission and every share are taken on the price net of that
// charge, for a card and a bank payment alike, so a seller receives the same whichever way the shopper pays and the charge passes
// straight through to the card companies (the same line as sales tax: money that only passes through is not price).
//
// Whole cents throughout, integer arithmetic only.

// Stripe's standard US card rate. One live sale agrees (31 cents on 50); a card from abroad costs the platform more, which the
// bank's unspent third of the commission on a card sale covers.
export const CARD_CHARGE_RATE_PARTS = Object.freeze({ num: 29, den: 1000 });
export const CARD_CHARGE_FIXED_CENTS = 30;
// Stripe's minimum for a bank debit. Paying by bank is offered only when the bank total reaches it.
export const BANK_MINIMUM_CENTS = 50;

export const PAYMENT_METHODS = Object.freeze(['card', 'bank']);

const wholeCents = (value) => Number.isInteger(value) && value >= 0;

// What the card companies charge on a card payment of `cardTotalCents`: the percentage rounded to the nearest cent (a half goes
// up, as Stripe's does), plus the fixed part. Never more than the payment itself, so the price net of it is never below zero.
// A payment of nothing (a free product) carries no charge.
export function cardChargeCents(cardTotalCents) {
  if (!wholeCents(cardTotalCents) || cardTotalCents === 0) return 0;
  const { num, den } = CARD_CHARGE_RATE_PARTS;
  const percentCents = Math.floor((cardTotalCents * num * 2 + den) / (den * 2));
  return Math.min(cardTotalCents, percentCents + CARD_CHARGE_FIXED_CENTS);
}

// A cart is one payment, so the charge is worked out once on its card total and split over the lines in proportion to each
// line's amount. Largest remainder, ties broken by the line's key, so the shares add up to the payment's figure exactly and the
// order of the cart never decides who carries the odd cent. `lines` is [{ listedCents, key }]; returns the card total, the
// charge, the bank total and one share per line, in the order given. A line's share is never more than the line.
export function splitCardCharge(lines) {
  const amounts = lines.map((line) => {
    if (!wholeCents(line?.listedCents)) throw new RangeError('listedCents must be a whole number of cents');
    return line.listedCents;
  });
  const cardTotalCents = amounts.reduce((sum, cents) => sum + cents, 0);
  const chargeCents = cardChargeCents(cardTotalCents);
  if (cardTotalCents === 0) return { cardTotalCents, cardChargeCents: 0, bankTotalCents: 0, shares: amounts.map(() => 0) };
  const shares = amounts.map((cents) => Math.floor((cents * chargeCents) / cardTotalCents));
  let left = chargeCents - shares.reduce((sum, cents) => sum + cents, 0);
  const byRemainder = amounts
    .map((cents, index) => ({ index, remainder: (cents * chargeCents) % cardTotalCents, key: String(lines[index].key ?? '') }))
    .filter((entry) => entry.remainder > 0)
    .sort((a, b) => b.remainder - a.remainder || (a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index));
  for (const entry of byRemainder) {
    if (left <= 0) break;
    shares[entry.index] += 1;
    left -= 1;
  }
  return { cardTotalCents, cardChargeCents: chargeCents, bankTotalCents: cardTotalCents - chargeCents, shares };
}

// Whether paying by bank can be offered for a payment whose bank total is `bankTotalCents`.
export function bankPaymentAvailable(bankTotalCents) {
  return wholeCents(bankTotalCents) && bankTotalCents >= BANK_MINIMUM_CENTS;
}

// The figures of one line (or of a payment of one product) for a way of paying:
//   listedCents        the price in the world for this line, shipping included: what a card pays;
//   priceCents         the price net of the card companies' charge: what a bank pays, and what every share is taken on;
//   cardChargeCents    the charge paid on top of priceCents (a card payment only, otherwise 0);
//   bankDiscountCents  what was taken off the price in the world (a bank payment only, otherwise 0);
//   chargedCents       what the shopper is charged for this line.
// `lineCardChargeCents` is this line's share of its payment's charge (from splitCardCharge); left out, the line is the whole
// payment and the charge is worked out on it.
export function paymentFigures(listedCents, method, lineCardChargeCents = undefined) {
  if (!wholeCents(listedCents)) throw new RangeError('listedCents must be a whole number of cents');
  if (!PAYMENT_METHODS.includes(method)) throw new RangeError('method must be card or bank');
  const charge = lineCardChargeCents === undefined ? cardChargeCents(listedCents) : lineCardChargeCents;
  if (!wholeCents(charge) || charge > listedCents) throw new RangeError('the card charge must be a whole number of cents, no more than the line');
  const priceCents = listedCents - charge;
  const paidByCard = method === 'card';
  return {
    method,
    listedCents,
    priceCents,
    cardChargeCents: paidByCard ? charge : 0,
    bankDiscountCents: paidByCard ? 0 : charge,
    chargedCents: paidByCard ? listedCents : priceCents,
  };
}
