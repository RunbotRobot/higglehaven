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
