// #5809 (leaf 3 of #5795; the design, with every figure, is on #5795): what one line of a payment comes to under the price model the
// owner decided on 2026-12-26 ("A bank price and a card price; the seller gets a plain 97% of the bank price"). The arithmetic is
// shared/bank-price.js; this file turns it into the amounts object computePurchaseAmounts (worker/lib/purchase-creation.js) hands
// every caller, so the quote, the pay-ways answer, the cart's quote and both checkouts price by it without each knowing the model.
//
// Built behind BANK_PRICE_MODEL_ENABLED, which is off: with it off nothing here runs and every figure is exactly what it was
// (worker/bank-price-amounts.test.js pins that). Switching it on is the owner's yes, never a session's merge.
//
// What each field of the amounts means under the model (the names are the ones every reader already uses):
//   totalCents            the line's BANK PRICE (the product's bank price for each one, plus the seller's shipping amount): what a
//                         bank pays for the line, and what every share is taken on;
//   listedCents           what a card pays for the line in this payment (its bank price plus its part of what a card adds);
//   cardChargeCents       that part, for a card payment (0 by bank): what the card adds to the payment, not the card companies'
//                         whole charge, because the processing share inside every bank price already goes toward it;
//   bankDiscountCents     the same part, for a bank payment (0 by card): what paying by bank did not pay;
//   chargeCents           what the shopper is charged for the line, sales tax included;
//   sellerReceivesCents   the whole cents of the seller's exact 97%, rounded DOWN. The part under a cent is carried per seller
//                         when the payment is finished (leaf 4, #5810), which can make a transfer one cent more than this;
//   commissionCents       totalCents less sellerReceivesCents, so "price less commission is what the seller is sent" stays true;
//   builderShareUnits     the builder's exact 1%; builderShareCents its whole cents, rounded down, as before;
//   platformShareCents    the rest of the commission (higglehaven's 1%, the processing 1%, and the under-a-cent remainders);
//   sellerShareUnits, platformShareUnits, processingShareUnits   the exact shares, in units (a millionth of a cent).
// The four exact shares add up to totalCents exactly, always.
import { HttpError, ERROR_CODES } from './http.js';
import { salesTaxCents } from './sales-tax-amount.js';
import { SHARE_UNITS_PER_CENT } from '../../shared/money.js';
import { BANK_MINIMUM_CENTS } from '../../shared/payment-price.js';
import { SHARE_PERCENT, bankPriceCents, cardTotalCents, cardPayment, sharesOfBankPrice } from '../../shared/bank-price.js';
import { PAYMENT_METHODS, splitCardCharge } from '../../shared/payment-price.js';

// The model prices a card and a bank payment differently, so it exists only where shoppers choose how to pay: the switch has no
// effect unless PAYMENT_CHOICE_ENABLED is on too. Off unless the variable is the string "true".
export function bankPriceModelEnabled(env) {
  return env?.BANK_PRICE_MODEL_ENABLED === 'true' && env?.PAYMENT_CHOICE_ENABLED === 'true';
}

// What commissionRatesFor(env) hands computePurchaseAmounts while the model is on. `bankPriceModel` is what that function
// branches on; the rates are kept for anything that reads them (3% in all, a third of it the builder's).
const commissionPercent = 100 - SHARE_PERCENT.seller;
export const BANK_PRICE_COMMISSION = Object.freeze({
  bankPriceModel: true,
  commissionRate: commissionPercent / 100,
  builderSplit: SHARE_PERCENT.builder / commissionPercent,
  builderSplitParts: Object.freeze({ num: SHARE_PERCENT.builder, den: commissionPercent }),
});

const wholeCents = (value) => Number.isInteger(value) && value >= 0;

// A product's bank price. Every stored product has one (migration 0308 and its two triggers keep it beside the price in the
// world); a product handed in without the column (a price being tried in Sell before it is saved) is a price typed in the
// world, whose bank price is bankPriceCents of it, the same figure the triggers store.
export function bankPriceOfProduct(template) {
  if (wholeCents(template?.bank_price_cents)) return template.bank_price_cents;
  return wholeCents(template?.price_cents) ? bankPriceCents(template.price_cents) : 0;
}

// #5813 (part of #5795): why the bank is not offered when the only reason is a total under a bank payment's minimum, said only while the
// model is on (so with it off the answer is what it always was). A returned payment's own reason is never replaced. The page says it
// in one line, the number from here ("Paying by bank starts at $0.50"), so a product of 19 to 49 cents by bank reads as card only, and why.
export function belowBankMinimumFields(env, offer, aboveMinimum) {
  if (!bankPriceModelEnabled(env) || aboveMinimum || offer?.notOfferedReason) return {};
  return { notOfferedReason: 'below_bank_minimum', bankMinimumCents: BANK_MINIMUM_CENTS };
}

// A price in the world from 1 to 31 cents has no bank price (the flat 30 cents of a card payment leaves nothing of it). Sell
// refuses such a price where it is typed (leaf 6, #5812); a product still carrying one cannot be priced, and says so here.
export function noBankPriceError() {
  return new HttpError('This product\'s price is too small to be paid for as it stands, and its seller needs to set it again. You were not charged.', 409, { code: ERROR_CODES.NOT_FOR_SALE });
}

// Whether a product has a price the model cannot charge (see noBankPriceError).
export function lacksBankPrice(template) {
  return template?.price_cents > 0 && bankPriceOfProduct(template) === 0;
}

// The amounts of one line. `payment` is `{ method, cardChargeCents }`: `cardChargeCents` is the line's part of what a card adds
// to its payment, from cardPartsOfPayment below when the line shares a payment with others. Left out, the line is the whole
// payment: one product alone, with no shipping, is charged its price in the world; anything else (more than one of it, or
// shipping in it) the card total of its bank price.
// With no `payment` at all nothing is being charged (a line being priced for a quote, or a purchase that takes no payment: an
// admin's no-card purchase, the e2e seam): `listedCents` still reads what a card would pay, and nothing is recorded as added
// or taken off, as before the model.
export function bankPriceLineAmounts(template, { quantity, buyerLabel, shippingCents }, payment, tax, maxCents) {
  const unitPriceCents = template.price_cents;
  const unitBankCents = bankPriceOfProduct(template);
  if (lacksBankPrice(template)) throw noBankPriceError();
  const totalCents = unitBankCents * quantity + shippingCents;
  const leastCardCents = cardTotalCents(totalCents);
  // Never under the card total of the bank price, whatever is stored: a card payment that left less than 99% of the bank price
  // would pay the three payees from money that was not collected.
  const aloneCardCents = quantity === 1 && shippingCents === 0 ? Math.max(unitPriceCents, leastCardCents) : leastCardCents;
  const method = payment?.method ?? 'card';
  if (!PAYMENT_METHODS.includes(method)) throw new HttpError('paymentMethod must be card or bank', 400);
  const addedCents = payment?.cardChargeCents === undefined ? aloneCardCents - totalCents : payment.cardChargeCents;
  if (!wholeCents(addedCents)) throw new RangeError('a line\'s part of what a card adds must be a whole number of cents');
  const listedCents = totalCents + addedCents;
  if (listedCents > maxCents) throw new HttpError(`total price must be ${maxCents} cents or fewer`, 400);
  const paidByCard = method === 'card';
  const cardChargeCents = payment && paidByCard ? addedCents : 0;
  const shares = sharesOfBankPrice(totalCents);
  const sellerReceivesCents = Math.floor(shares.sellerUnits / SHARE_UNITS_PER_CENT);
  const commissionCents = totalCents - sellerReceivesCents;
  const builderShareCents = Math.floor(shares.builderUnits / SHARE_UNITS_PER_CENT);
  // Sales tax is on what the shopper pays before tax (the card total by card, the bank price by bank), and no share is taken on it.
  const taxCents = tax ? salesTaxCents(totalCents + cardChargeCents, tax.rateBps) : 0;
  return {
    quantity, buyerLabel, unitPriceCents, unitBankCents, totalCents, commissionCents,
    builderShareCents, builderShareUnits: shares.builderUnits, platformShareCents: commissionCents - builderShareCents,
    sellerShareUnits: shares.sellerUnits, platformShareUnits: shares.platformUnits, processingShareUnits: shares.processingUnits,
    shippingCents, chargeCents: totalCents + cardChargeCents + taxCents,
    taxCents, taxRateBps: tax ? tax.rateBps : null, taxLocationCode: tax ? (tax.locationCode ?? null) : null,
    listedCents, paymentMethod: method, cardChargeCents, bankDiscountCents: payment && !paidByCard ? addedCents : 0,
    applicationFeeCents: commissionCents + cardChargeCents, sellerReceivesCents,
    bankPriceModel: true,
  };
}

// One payment of several lines: each line's part of what paying by card adds, in the order given, to hand back to
// computePurchaseAmounts as `payment.cardChargeCents`. `pricedAlone` is each line priced with no way of paying (so each as if
// it were the whole payment) and `keys` a stable key for each (it breaks an exact tie, so the order of a cart never decides
// who carries the odd cent).
//   Under the model the card total is worked out once on the sum of the bank prices (one flat 30 cents a payment) and what
//   it adds is split by bank price; a payment of one priced line is charged what that line costs alone (its price in the world).
//   Before the model it is the card companies' charge on the sum of the prices in the world, split by price (#5139).
//   `alsoCollectedCents` (#5814): bank prices the payment collects that are none of these lines, which is what the shopper's tab
//   owes. The card total is then that of all of it and these lines carry the whole addition; one line is no longer "alone".
export function cardPartsOfPayment(commission, pricedAlone, keys, { alsoCollectedCents = 0 } = {}) {
  if (commission?.bankPriceModel) {
    const lines = pricedAlone.map((amounts, i) => ({ bankCents: amounts.totalCents, key: keys[i] }));
    if (alsoCollectedCents > 0) return cardPayment(lines, { alsoCollectedCents }).added;
    // A free line pays nothing and is not a second thing in the payment: one priced line is still "alone".
    const paying = pricedAlone.filter((amounts) => amounts.totalCents > 0);
    return cardPayment(lines, paying.length === 1 ? { chargedCents: paying[0].listedCents } : {}).added;
  }
  return splitCardCharge(pricedAlone.map((amounts, i) => ({ listedCents: amounts.listedCents, key: keys[i] }))).shares;
}
