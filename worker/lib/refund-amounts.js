// #4982 (shipping, under #4394): what a refund of one order returns. Shipping is inside the price ("Shipping is inside
// the price"), and a seller's combined shipping for the items bought together is lower than the sum of each on its own
// (the first item at its first amount, the rest at "each additional product"). So the amount a refund returns cannot be the
// line's own share of that shipping, which depends on which line the split happened to give the first-item amount:
// after a refund the buyer has paid what the items they KEPT would have cost on their own. The line's refundable
// shipping is therefore the seller's combined shipping for the lines that are still unrefunded (this one included)
// minus the combined shipping for the lines that would remain, and the 99% rule (#651) then applies to the line's price
// plus that difference. Refunds taken one after another add up to exactly what was charged for shipping.
//
// Only a line of a basket that holds more than one line of the same seller can differ from the plain 99% of its own
// total; a single purchase, a basket line alone with its seller, an order with no shipping amounts recorded (made
// before 0263, or while the shipping switch was off) and any line whose siblings lack them keep today's figure.
import { refundAmountCents } from './purchase-record.js';
import { shippingSharesCents } from './basket-quote.js';

const GROUP_SQL = `
  SELECT p.purchase_id AS purchase_id, p.refunded_at AS refunded_at, p.total_cents AS total_cents,
         p.shipping_cents AS shipping_cents, l.quantity AS quantity, l.instance_id AS instance_id,
         l.shipping_first_cents AS first_cents, l.shipping_additional_cents AS additional_cents
  FROM purchases p
  JOIN basket_order_lines l ON l.basket_order_id = p.basket_order_id AND l.line_no = p.basket_line_no
  WHERE p.basket_order_id = ? AND p.seller_id IS ?
`;

// #5115: `taxCents` is the sales tax the order carried (0 for every order made before it, or with the switch off). A refund returns it in
// full on top of `refundCents` (owner, 2026-12-06: "a refund returns all of the tax"); the 99% rule (#651) is on the price part alone.
// #5814: an order sold on a tab and not yet collected has been paid for by nobody, so a refund of it returns nothing to the buyer (it comes
// off their tab): the lists that show a count and a total before a bulk refund must not count money that will not be sent.
const uncollectedOnTab = (purchase) => Boolean(purchase.tab_id) && !purchase.payment_intent_id;
const plain = (purchase) => (uncollectedOnTab(purchase)
  ? { grossCents: purchase.total_cents, refundCents: 0, taxCents: 0 }
  : { grossCents: purchase.total_cents, refundCents: refundAmountCents(purchase.total_cents), taxCents: purchase.tax_cents || 0 });

// #5139, #5811: what the card companies keep of a card payment when it is refunded, for the sentence the buyer reads ("so $X of
// what you paid does not come back"). For an order made before the price model that is the stored card charge: the whole of
// what a card added, since the commission was taken on the price net of it. Under the price model (the order carries its exact
// shares) the stored figure is only what a card ADDED to the bank price ($0.70 on $20.00), and the processing share of the
// bank price went toward the card companies' charge as well ($0.20), so what does not come back is both: the buyer paid
// $20.70 and gets $19.80, and telling them $0.70 would leave 20 cents unexplained. A bank payment has no such sentence.
export function cardChargeKeptOnRefund(purchase, details) {
  if (!purchase.payment_intent_id) return 0;
  const addedCents = purchase.card_charge_cents || 0;
  if (purchase.seller_share_units == null || purchase.payment_method !== 'card') return addedCents;
  return addedCents + Math.max(0, (details?.grossCents ?? purchase.total_cents) - (details?.refundCents ?? refundAmountCents(purchase.total_cents)));
}

const linesOf = (rows) => rows.map((r) => ({ quantity: r.quantity, firstCents: r.first_cents, additionalCents: r.additional_cents, key: r.instance_id }));
const combined = (rows) => shippingSharesCents(linesOf(rows)).reduce((sum, cents) => sum + cents, 0);

// The refund details for each of `purchases`, taken in the order given, as the refund actions will make them: a purchase
// earlier in the list is treated as already refunded when the next one is worked out, which is exactly what has happened
// by the time the action reaches it. Returns Map(purchaseId -> { grossCents, refundCents }): `grossCents` is the amount
// the buyer's refund is worked out from (price plus the refundable part of shipping) and `refundCents` is 99% of it.
export async function refundDetailsForBatch(db, purchases, groups = new Map()) { // groups: `${basketOrderId}\n${sellerId}` -> { rows, gone }
  const details = new Map();
  for (const purchase of purchases) {
    details.set(purchase.purchase_id, plain(purchase));
    if (!purchase.basket_order_id || !(purchase.shipping_cents > 0)) continue;
    const key = `${purchase.basket_order_id}\n${purchase.seller_id ?? ''}`;
    if (!groups.has(key)) {
      const { results } = await db.prepare(GROUP_SQL).bind(purchase.basket_order_id, purchase.seller_id ?? null).all();
      const usable = results.length > 1 && results.every((r) => Number.isInteger(r.first_cents) && Number.isInteger(r.additional_cents));
      groups.set(key, { rows: usable ? results : null, gone: new Set() });
    }
    const group = groups.get(key);
    if (!group.rows) continue;
    const target = group.rows.find((r) => r.purchase_id === purchase.purchase_id);
    if (!target) continue;
    // The lines still standing: not refunded, and not refunded earlier in this batch. The target is always in the set,
    // whether or not its own guard has already marked it refunded.
    const standing = group.rows.filter((r) => r.purchase_id === target.purchase_id || (!r.refunded_at && !group.gone.has(r.purchase_id)));
    const remaining = standing.filter((r) => r.purchase_id !== target.purchase_id);
    const shippingBack = combined(standing) - combined(remaining);
    // #5004: a line is never given back more shipping than the whole order charged the seller's lines for it. The
    // shares telescope to the combined figure, so this only bites on an older row whose recorded shipping is below what
    // its first and each-additional amounts now work out to (a first amount under the additional one); a running cap on
    // the sum of grosses across separate refunds needs the refunded gross recorded per purchase (#4997).
    const orderShippingCents = group.rows.reduce((sum, r) => sum + r.shipping_cents, 0);
    const grossCents = Math.max(0, target.total_cents - target.shipping_cents + Math.min(shippingBack, orderShippingCents));
    details.set(purchase.purchase_id, { grossCents, refundCents: refundAmountCents(grossCents), taxCents: purchase.tax_cents || 0 });
    group.gone.add(target.purchase_id);
  }
  return details;
}

// What a refund of each of `purchases` WOULD return if it were pressed on its own now (not one after another): for the
// seller's order lists, which show the figure beside each Refund button. One read of the order per seller and basket.
export async function refundCentsEach(db, purchases) {
  const groups = new Map();
  const out = new Map();
  for (const purchase of purchases) {
    const alone = new Map([...groups].map(([key, group]) => [key, { rows: group.rows, gone: new Set() }]));
    const details = await refundDetailsForBatch(db, [purchase], alone);
    for (const [key, group] of alone) if (!groups.has(key)) groups.set(key, { rows: group.rows, gone: new Set() });
    out.set(purchase.purchase_id, details.get(purchase.purchase_id).refundCents);
  }
  return out;
}

export async function refundDetailsFor(db, purchase) {
  return (await refundDetailsForBatch(db, [purchase])).get(purchase.purchase_id);
}
