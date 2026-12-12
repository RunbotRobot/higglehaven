// #5112 (Washington sales tax 4/9, part of #1402): how much tax a sale carries, from the rate the state's lookup gave
// (worker/lib/sales-tax-rate.js: `rateBps` in basis points, `locationCode`). Pure and whole-number only; nothing here reads a
// switch, the database or Stripe, and nothing calls it with a rate until #5113 (single purchase) and #5114 (the cart) wire the
// lookup in behind SALES_TAX_ENABLED, which stays off.
//
// The taxable base is the whole of what the buyer is charged before tax: goods plus the shipping that is already inside the
// price ("Shipping is inside the price, the shares are taken on all of it"). Tax is never part of what the commission, the
// builder's share, the platform's share, the seller's earnings or their yearly gross are taken on: those stay on the base
// ("our 2% is calculated pre-tax", owner 2026-12-06).
//
// Rounding: to the nearest cent, a half cent rounding up, on the sale as a whole (not per unit, not per line item). That is
// the common reading of Washington's rule and has not been confirmed by the owner's CPA (#1402); it is one line here so a
// correction is a one-line change.

export function salesTaxCents(baseCents, rateBps) {
  if (rateBps == null) return 0;
  if (!Number.isInteger(baseCents) || baseCents < 0) throw new TypeError('salesTaxCents needs a whole, non-negative base in cents');
  if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps >= 10_000) throw new TypeError('salesTaxCents needs a whole rate in basis points, under 100%');
  return Math.floor((baseCents * rateBps + 5_000) / 10_000);
}
