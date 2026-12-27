// #5812 (leaf 6 of #5795, slice b1): the arithmetic behind Sell's two price fields, in one place for every surface that types a price. Pure:
// no page, no network. The server's own arithmetic is shared/bank-price.js (the same file the worker saves with), so a figure shown here is
// the figure stored. Drawn only while GET /api/basket-config says bankPriceModel (the owner's yes).
//
// A seller types ONE of "Price in the world (by card)" and "Price by bank"; the other follows. The typed one is kept exactly as typed.
import { cardTotalCents, bankPriceCents, hasBankPrice, sharesOfBankPrice, LEAST_CARD_PRICE_CENTS } from '../../shared/bank-price.js';

const UNITS_PER_CENT = 1_000_000;

// Whole cents from what was typed ("19.40", "$1,019.40", "20"), or null when it does not read as an amount (blank, stray character, a fraction of a cent).
export function centsFromText(text) {
  const cleaned = String(text ?? '').trim().replace(/[$,]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

export function textFromCents(cents) {
  return (cents / 100).toFixed(2);
}

const money = (cents) => '$' + (cents / 100).toFixed(2);
// The two fields' own words. They live here, with the other words of the two prices, so the assistant handbook's test can
// hold the handbook to them (#5816) without loading the page code that draws the fields.
export const CARD_LABEL = 'Price in the world (by card)';
export const BANK_LABEL = 'Price by bank';
export const BELOW_LEAST_MESSAGE = 'A price in the world is free or at least ' + money(LEAST_CARD_PRICE_CENTS) + '. For a smaller price, type the bank price instead.';

// Which field was typed ('card' = Price in the world, 'bank') and its text: { typedCents, otherText, bankCents } with the other field's text, or
// { problem } when the typed one cannot be a price (the in-world price from 1 to 31 cents has no bank price). A blank or unreadable field
// says nothing here: the form's own check says "Enter a price" when the seller moves on.
export function followTyped(which, text) {
  const typedCents = centsFromText(text);
  if (typedCents === null) return { typedCents: null, otherText: '', bankCents: null };
  if (which === 'bank') {
    const cardCents = cardTotalCents(typedCents);
    return { typedCents, otherText: textFromCents(cardCents), bankCents: typedCents };
  }
  if (!hasBankPrice(typedCents)) return { typedCents, otherText: '', bankCents: null, problem: BELOW_LEAST_MESSAGE };
  const bankCents = bankPriceCents(typedCents);
  return { typedCents, otherText: textFromCents(bankCents), bankCents };
}

// What goes in a product save for the typed price (worker/lib/bank-price-save.js reads exactly this).
export function priceFieldsForSave(which, typedCents) {
  return which === 'bank' ? { priceTyped: 'bank', bankPriceCents: typedCents } : { priceTyped: 'card', priceCents: typedCents };
}

// The line under the fields: the seller receives exactly 97% of the bank price, however the shopper pays. A bank price whose 97% is not a whole
// cent says the part of a cent is carried to the next sale (it is, exactly, by the seller's carry), so the sentence stays true at every price.
export function youReceiveLine(bankCents) {
  if (!Number.isInteger(bankCents) || bankCents <= 0) return '';
  const units = sharesOfBankPrice(bankCents).sellerUnits;
  const whole = Math.floor(units / UNITS_PER_CENT);
  if (units % UNITS_PER_CENT === 0) return 'You receive ' + money(whole) + ', which is 97% of the bank price, however the shopper pays.';
  return 'You receive ' + money(whole) + ' and part of a cent that is carried to your next sale, which is 97% of the bank price, however the shopper pays.';
}
