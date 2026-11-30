// #4812 (part of #4394, shipping 6/8, slice 4): the two ways the owner may choose between to show what shipping costs
// (#4603): inside the price ('included') or as its own line ('separate'). Both read the same server figures, `totalCents`
// (the goods) and `shippingCents`, so they can never disagree about what is charged; only the words differ. With no
// shipping to show (the cost is 0, which is every order while the server switch is off) all of this says exactly what it said
// before. With shipping and no switch set, the honest form is the separate line. `money` formats cents.
import { shippingCostDisplay } from '../catalog/shippingCostSwitch.js';

export function effectiveShippingDisplay(display = shippingCostDisplay()) {
  return display === 'included' ? 'included' : 'separate';
}

// The checkout sheet's summary as lines: the goods (or, 'included', goods plus shipping) and, 'separate', a shipping line.
export function checkoutSummaryLines({ name, goodsCents, shippingCents = 0 }, money, display) {
  if (!(shippingCents > 0)) return [`${name} — ${money(goodsCents)}`];
  if (effectiveShippingDisplay(display) === 'included') return [`${name} — ${money(goodsCents + shippingCents)} (shipping included)`];
  return [`${name} — ${money(goodsCents)}`, `Shipping ${money(shippingCents)}`];
}

// One order's amount in My purchases: goods plus shipping as one figure ('included'), or goods and the shipping beside it.
export function orderAmountText({ totalCents, shippingCents = 0 }, money, display) {
  if (!(shippingCents > 0)) return money(totalCents);
  if (effectiveShippingDisplay(display) === 'included') return money(totalCents + shippingCents);
  return `${money(totalCents)} + ${money(shippingCents)} shipping`;
}
