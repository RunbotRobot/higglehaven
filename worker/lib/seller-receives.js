// #5142 (part of #5126): what a seller receives from one sale at a price, for the line under a price field in Sell.
//
// With the payment switch on, a seller no longer receives a flat share of the price they type: the card companies' charge
// comes off first (whichever way the shopper pays, so the seller gets the same either way), then the commission. A seller
// who is not told the figure finds out from their first sale. So the price fields ask this route as the seller types.
//
// The figure is worked out by computePurchaseAmounts, the function the checkout itself uses, with the same rates and the
// same way of paying: a page cannot disagree with the charge. While PAYMENT_CHOICE_ENABLED is off the answer is
// `{ shown: false }` and no line is drawn: what is live today is as it was.
//
// It is the product's own price on its own. Shipping a seller charges is added to what the shopper pays and the shares are
// taken on it too; a cart is one payment, so the fixed part of the card companies' charge is shared between its products.
import { HttpError, json } from './http.js';
import { computePurchaseAmounts, commissionRatesFor, paymentChoiceEnabled, paymentChoiceFor } from './purchase-creation.js';

// GET /api/seller-receives?priceCents=1000
export function handleSellerReceives(env, url) {
  if (!paymentChoiceEnabled(env)) return json({ shown: false });
  const raw = url.searchParams.get('priceCents') ?? '';
  if (!/^\d{1,12}$/.test(raw)) throw new HttpError('priceCents must be a whole number of cents', 400);
  const priceCents = Number(raw);
  if (priceCents < 1) throw new HttpError('priceCents must be at least 1', 400);
  // A price over the ceiling is refused by computePurchaseAmounts itself, in the words the checkout uses.
  const rates = commissionRatesFor(env);
  const amounts = computePurchaseAmounts({ price_cents: priceCents }, {}, null, null, rates, paymentChoiceFor(env, 'card'));
  return json({
    shown: true,
    priceCents,
    // What the card companies charge on a card payment of this price; a shopper who pays by bank does not pay it.
    cardChargeCents: amounts.cardChargeCents,
    // The price net of that charge: what a bank payment pays, and what the commission is taken on.
    netPriceCents: amounts.totalCents,
    commissionCents: amounts.commissionCents,
    commissionPercent: Math.round(rates.commissionRate * 100),
    receiveCents: amounts.sellerReceivesCents,
  });
}
