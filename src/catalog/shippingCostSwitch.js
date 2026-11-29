// #4812 (part of #4394, shipping 6/8): the one switch behind everything about what shipping costs. The owner has not yet
// said whether a zone's cost shows inside the price or as its own line (#4603), so both ways are built and this picks
// between them: off (the live site), 'included' or 'separate' (`?shipcost=included` / `?shipcost=separate`, for the owner to try).
// Nothing a seller or a shopper sees changes while it is off.
export const SHIPPING_COST_DISPLAYS = ['included', 'separate'];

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
