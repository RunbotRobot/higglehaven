// #5812 (leaf 6 of #5795, slice a): a seller types ONE of a product's two prices, and the server keeps both. Behind
// BANK_PRICE_MODEL_ENABLED (off unless the variable is the string "true"; switching it on is the owner's yes). With the switch off
// nothing in this file changes a request: `priceCents` is the price in the world, as it always was, and migration 0308's triggers
// keep the bank price in step with it.
//
// With it on, a request that names a price may say which price it typed:
//   { priceTyped: 'card', priceCents }        the price in the world; the bank price follows from it
//   { priceTyped: 'bank', bankPriceCents }    the bank price; the price in the world follows (the least card total that covers it)
// The typed one is kept exactly as typed (price_typed), the other is derived by shared/bank-price.js, and the existing writers see
// only `priceCents` (the price in the world, as ever), so no reader and no other write path changes.
import { HttpError } from './http.js';
import { bankPriceModelEnabled } from './bank-price-amounts.js';
import { pricesFromTyped, hasBankPrice, bankPriceCents, LEAST_CARD_PRICE_CENTS } from '../../shared/bank-price.js';

// One definition of the switch, for the save path and for everything that prices (#5809, agreed on #5826): the model is on only when
// BANK_PRICE_MODEL_ENABLED and PAYMENT_CHOICE_ENABLED are both "true", because without the choice of how to pay nothing can be priced
// two ways, and Sell must not draw two price fields while every charge uses the earlier arithmetic.

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
export const PRICE_BELOW_LEAST_MESSAGE = `A price in the world is free or at least ${dollars(LEAST_CARD_PRICE_CENTS)}. For a smaller price, type the bank price instead.`;

const wholeCents = (value) => Number.isInteger(value) && value >= 0;

// Reads the typed price out of `input` and, when the switch is on and the request typed one, rewrites `input.priceCents` to the
// price in the world so the writers below it read what they always read. Returns { priceTyped, bankPriceCents } for the caller to
// settle after its write, or null when nothing was typed (or the switch is off): then nothing is touched.
export function readTypedPrice(env, input) {
  if (!bankPriceModelEnabled(env) || !input || typeof input !== 'object') return null;
  // A request that names a price without saying which it typed (an older page) typed the price in the world, as it always did. Without
  // this, an edit of a product that was last typed 'bank' would leave it typed 'bank' with a bank price that no longer matches.
  const typed = input.priceTyped ?? (input.priceCents == null ? undefined : 'card');
  if (typed === undefined) return null;
  if (typed !== 'card' && typed !== 'bank') throw new HttpError('priceTyped must be card or bank', 400);
  if (typed === 'bank') {
    if (!wholeCents(input.bankPriceCents)) throw new HttpError('bankPriceCents must be a whole number of cents', 400);
    const prices = pricesFromTyped('bank', input.bankPriceCents);
    input.priceCents = prices.cardCents;
    return { priceTyped: 'bank', bankPriceCents: prices.bankCents };
  }
  if (!wholeCents(input.priceCents)) throw new HttpError('priceCents must be a whole number of cents', 400);
  if (!hasBankPrice(input.priceCents)) throw new HttpError(PRICE_BELOW_LEAST_MESSAGE, 400);
  return { priceTyped: 'card', bankPriceCents: bankPriceCents(input.priceCents) };
}

// After the writer has stored the price in the world: record which price was typed and the bank price exactly. For a price typed
// in the world this is what the migration's triggers already wrote, said again so an edit from a bank-typed product back to a card
// price resets it (the trigger leaves a product typed 'bank' alone). This statement does not touch price_cents, so it fires no trigger.
export async function settleTypedPrice(db, templateId, typed) {
  if (!typed) return;
  await db.prepare('UPDATE catalog_templates SET price_typed = ?, bank_price_cents = ? WHERE template_id = ?')
    .bind(typed.priceTyped, typed.bankPriceCents, templateId).run();
}
