// #4812 (part of #4394, shipping 6/8): the address switch behind what a seller can set for shipping. The owner decided how a
// cost shows (#4603, 2026-11-30: inside the price, one figure), so there is one way left and this only says whether the cost
// fields are drawn: `?shipcost=included` for the owner to try, off on the live site. Nothing a seller or a shopper sees changes
// while it is off. It goes when the client reads the server switch (SHIPPING_COSTS_ENABLED) instead.
export const SHIPPING_COST_DISPLAYS = ['included'];

export function shippingCostDisplayFromSearch(search) {
  const value = new URLSearchParams(search).get('shipcost');
  return SHIPPING_COST_DISPLAYS.includes(value) ? value : null;
}

export function shippingCostDisplay() {
  return typeof location === 'undefined' ? null : shippingCostDisplayFromSearch(location.search);
}

// Dollars typed by a seller ("12.50", "$12", "") to whole cents; '' is no cost (0). NaN when it is not an amount.
export function shippingCostCentsFromInput(text) {
  const clean = String(text ?? '').trim().replace(/^\$/, '');
  if (clean === '') return 0;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(clean)) return Number.NaN;
  return Math.round(Number(clean) * 100);
}

// #4603 (slice 3): the optional lower amount for each item after the first, in dollars. Empty means none (each further item costs
// the zone's own amount again, which is NOT the same as typing 0, free). null when empty, NaN when it is not an amount.
export function shippingAdditionalCentsFromInput(text) {
  if (String(text ?? '').trim() === '') return null;
  return shippingCostCentsFromInput(text);
}

// The one refusal for the pair, in the seller's words (null when fine): the each-additional amount can only lower the shipping.
export function shippingAdditionalProblem(costCents, additionalCents) {
  if (additionalCents === null || additionalCents === undefined) return null;
  if (Number.isNaN(additionalCents)) return 'Enter each additional item as dollars, like 4.00, or leave it empty.';
  if (!(costCents > 0)) return 'Set the shipping cost first, then a lower amount for each additional item.';
  if (additionalCents > costCents) return 'Each additional item cannot cost more than the first.';
  return null;
}

// What to store for a zone: the amount, or nothing (empty, or the same as the zone's own amount, which says nothing).
export function shippingAdditionalToStore(costCents, additionalCents) {
  if (additionalCents === null || additionalCents === undefined || Number.isNaN(additionalCents)) return null;
  if (!(costCents > 0) || additionalCents >= costCents) return null;
  return additionalCents;
}
