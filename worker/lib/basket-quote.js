// #4613 (Basket 3/7, part of #4604, under #4394): the read-only quote of a basket. Showing the basket asks the server
// to re-judge every line exactly as Buy would (`resolvePurchaseTarget`, the one function the single-product quote and
// the purchase share, so a basket and a Buy cannot disagree) and to price what can be bought, with shipping by the
// rule in #4604's design. It creates nothing and touches no card; paying (#4614) will run the same function again and
// refuse, line by line, whatever this says is not "ok". No line is ever dropped silently: each line comes back with a
// status of its own.
import { json, HttpError, ERROR_CODES } from './http.js';
import { checkRateLimit } from './rate-limit.js';
import { requireVerifiedSession } from './auth.js';
import { heldCartLinesRefused, HELD_CAP_MESSAGE } from './held-sales.js'; // #5272
import { heldMaxDays } from './held-sales-state.js';
import { resolvePurchaseTarget, computePurchaseAmounts, commissionRatesFor, shippingCostsEnabled, paymentChoiceEnabled } from './purchase-creation.js';
import { cardPartsOfPayment, lacksBankPrice, noBankPriceError } from './bank-price-amounts.js'; // #5809
import { requiresShippingAddress, shippingCostCentsOf, shippingAdditionalCostCentsOf, shipsToCountryOf } from './shipping-address.js';
import { startingAddressPriceFieldsFor } from './addresses.js'; // #4970
import { isOnceOnlyCategory, DIGITAL_ONCE_MESSAGE } from './basket.js'; // #5256
import { tabOfferForCartLines } from './tab-offer.js'; // #5784

const BASKET_QUOTE_RATE_LIMIT_MAX = 60;

// Per-item shipping, in the buyer's zone: the cost the seller stored for that zone (#4812; a product with none costs
// nothing). Read only while the server switch is on and only when the buyer's destination country is known, so with the
// switch off, or no country given, every amount is zero and the rule below runs on zeros exactly as before. The seller's
// "each additional product" amount for the zone (#4603), when one is set, is read here too and nowhere else.
export function shippingAmountsFor(template, destinationCountry = null, enabled = false, destinationPostalCode = null) {
  // #4951: a digital good, avatar or animation is never sent anywhere, so it has no shipping even when a seller stored
  // zone costs on it before ticking the digital disclaimer; checkout gives it no address, so the quote must not either.
  const live = enabled && destinationCountry && requiresShippingAddress(template);
  return {
    firstCents: live ? shippingCostCentsOf(template, destinationCountry, destinationPostalCode) : 0,
    additionalCents: live ? shippingAdditionalCostCentsOf(template, destinationCountry, destinationPostalCode) : null,
  };
}

// The rule (#4604 design, section 5): for one seller, the buyer pays each item's per-item amount, except that every
// item after the first is charged its "each additional product" amount when the seller set one (otherwise its own
// per-item amount). The first item is the one with the largest per-item amount, so the order things were added never
// changes the price. `lines` are { quantity, firstCents, additionalCents } for ONE seller; a quantity of 3 is three
// items. Nothing is netted across sellers: the caller groups by seller first.
export function combinedShippingCents(lines) {
  return shippingSharesCents(lines).reduce((sum, cents) => sum + cents, 0);
}

// #4951: the same rule split per line, so a basket's lines add up to the seller's one amount: the line with the
// largest per-item amount carries the first item (its first amount, then its own additional items), every other line
// carries its additional amount for each of its items. The quote and the checkout both read this one function, so what
// is shown and what is charged cannot differ. Returns one amount per input line, in the same order (0 for a line with
// no items). Like the rule above, for ONE seller.
export function shippingSharesCents(lines) {
  const shares = lines.map(() => 0);
  const indexes = lines.map((l, i) => (l.quantity > 0 ? i : -1)).filter((i) => i >= 0);
  if (!indexes.length) return shares;
  const additionalOf = (l) => (Number.isInteger(l.additionalCents) ? l.additionalCents : l.firstCents);
  // The line whose per-item amount is largest supplies the first item; ties go to the cheaper additional amount, and a
  // full tie (two products with the same amounts) to the smaller `key` (the placed item's id, #4982), so the result
  // never depends on the order the lines were added to the basket: the same two items always split the same way, and
  // so refund the same figures, whichever went in first. A line with no `key` keeps the first-line-wins result.
  const keyOf = (l) => (typeof l.key === 'string' ? l.key : null);
  const beats = (l, cur) => {
    if (l.firstCents !== cur.firstCents) return l.firstCents > cur.firstCents;
    if (additionalOf(l) !== additionalOf(cur)) return additionalOf(l) < additionalOf(cur);
    return keyOf(l) !== null && keyOf(cur) !== null && keyOf(l) < keyOf(cur);
  };
  let lead = indexes[0];
  for (const i of indexes) if (beats(lines[i], lines[lead])) lead = i;
  for (const i of indexes) {
    const l = lines[i];
    shares[i] = i === lead ? l.firstCents + additionalOf(l) * (l.quantity - 1) : additionalOf(l) * l.quantity;
  }
  return shares;
}

// #4951: the shipping each line of a basket is charged, from the per-line inputs of `shippingAmountsFor`
// (`{ sellerId, quantity, firstCents, additionalCents }`): grouped by seller (nothing is netted across sellers), then split
// by `shippingSharesCents`. One amount per input line, in order. The checkout calls this for the lines it charges and the
// quote calls it for the lines it shows, so the two are the same figure by construction.
export function basketShippingShares(lines) {
  const shares = lines.map(() => 0);
  const bySeller = new Map();
  lines.forEach((l, i) => {
    const key = l.sellerId ?? '';
    if (!bySeller.has(key)) bySeller.set(key, []);
    bySeller.get(key).push(i);
  });
  for (const indexes of bySeller.values()) {
    const part = shippingSharesCents(indexes.map((i) => lines[i]));
    indexes.forEach((i, n) => { shares[i] = part[n]; });
  }
  return shares;
}

// #5769: a line priced 0 from a real seller that takes no card moves no money: the checkout takes it with no payment and charges only
// the other lines. One rule, here, for the checkout and for anything in the quote that must equal what the checkout charges (#5809).
export function isFreeCartLine(line) {
  return line.paysWithCard === false && line.unitPriceCents === 0 && !!line.sellerId;
}
// #5784: a priced line that takes no card is an admin's test purchase from a seller whose payouts are not finished (#653, #5120): the
// order is recorded, nothing is charged and nobody is paid. Only an admin is ever answered `paysWithCard: false` for a priced product
// (resolvePurchaseTarget refuses everyone else), so this needs no second check of who is asking. It was Buy's alone; the cart now
// takes it the way it takes a free line, and counts it in no total. A product with no seller (scenery) is never one.
export function isTestCartLine(line) {
  return line.paysWithCard === false && Number.isInteger(line.unitPriceCents) && line.unitPriceCents > 0 && !!line.sellerId;
}
// Either kind: a line the checkout takes with no payment.
export function isNoCardCartLine(line) {
  return isFreeCartLine(line) || isTestCartLine(line);
}

// What a refusal from the shared purchase checks means for one line of a basket.
function statusFor(error) {
  if (error.status === 404) return 'item_gone';
  switch (error.code) {
    case ERROR_CODES.SOLD_OUT: return 'sold_out';
    case ERROR_CODES.SELLER_SUSPENDED: return 'seller_not_selling';
    case ERROR_CODES.NOT_FOR_SALE: return 'not_for_sale';
    case ERROR_CODES.SELLER_NOT_READY: return 'seller_not_ready';
    case ERROR_CODES.ALREADY_OWNED: return 'already_owned';
    default: return 'cannot_buy';
  }
}

// Prices the signed-in person's own basket. `expectedUnitPriceCents` maps instanceId to the unit price the person last
// saw; a line whose live price differs is "price_changed" with the new price, like Buy's own check (#4456).
export async function priceBasket(env, user, lines, expectedUnitPriceCents = new Map(), destinationCountry = null, destinationPostalCode = null, report = null) {
  const db = env.DB;
  const shippingOn = shippingCostsEnabled(env);
  // First every line is judged on its own (the shared function), then shipping is split across each seller's lines
  // (#4951), then each line is priced with its share, so the lines add up to the seller's one amount and the commission
  // is on the full amount charged, shipping included, exactly as the checkout takes it.
  const resolved = [];
  const onceSeen = new Set(); // #5256: an avatar or an animation is bought once: one line, quantity one
  for (const line of lines) {
    const base = { instanceId: line.instance_id, quantity: line.quantity };
    try {
      // #5272: `allowHeld`: with held sales on, a seller who has not finished payout set-up is sold from in a cart as from Buy (`held`).
      const { template, paysWithCard, held, payoutsState } = await resolvePurchaseTarget(env, db, user, line.instance_id, null, { allowHeld: true });
      if (isOnceOnlyCategory(template.category)) {
        if (line.quantity > 1 || onceSeen.has(template.template_id)) throw new HttpError(DIGITAL_ONCE_MESSAGE, 409);
        onceSeen.add(template.template_id);
      }
      const expected = expectedUnitPriceCents.get(line.instance_id);
      const changed = Number.isInteger(expected) && expected !== template.price_cents;
      resolved.push({ base, template, paysWithCard, payoutsState: payoutsState ?? null, held: held === true, changed, expected, shipping: shippingAmountsFor(template, destinationCountry, shippingOn, destinationPostalCode) });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      resolved.push({ base, error });
    }
  }
  // #4970: `report`, when given, is told whether a shipped line is not sent to the destination (its seller's list leaves that country
  // out), so the caller can say the figures are not final: the checkout refuses such a line, and a figure of 0 shipping for it is not a price.
  if (report) report.cannotShipThere = !!destinationCountry && resolved.some((r) => !r.error && requiresShippingAddress(r.template) && !shipsToCountryOf(r.template, destinationCountry));
  // #5809: under the price model a product whose price has no bank price cannot be charged; it is listed as a line that cannot be bought,
  // with the sentence the purchase itself gives, like a sold-out line.
  if (commissionRatesFor(env).bankPriceModel) {
    for (const r of resolved) if (!r.error && lacksBankPrice(r.template)) r.error = noBankPriceError();
  }
  // A line that can be bought shares its seller's amount with that seller's other buyable lines; one that cannot is
  // priced on its own for display (it counts toward no total).
  const buyable = resolved.filter((r) => !r.error && !r.changed);
  const buyableShares = basketShippingShares(buyable.map((r) => ({ sellerId: r.template.seller_id ?? null, key: r.base.instanceId, quantity: r.base.quantity, ...r.shipping })));
  buyable.forEach((r, i) => { r.shippingCents = buyableShares[i]; });
  for (const r of resolved) {
    if (!r.error && r.changed) r.shippingCents = shippingSharesCents([{ quantity: r.base.quantity, ...r.shipping }])[0];
  }
  // #5272: a seller's held lines in one cart are counted together against their caps; a line there is no room for is listed as one
  // that cannot be bought, with the sentence, like a sold-out line. The checkout makes the same check on the amounts it charges.
  const heldShare = (r) => {
    const a = computePurchaseAmounts(r.template, { quantity: r.base.quantity }, null, { fixedCents: r.shippingCents, enabled: shippingOn }, commissionRatesFor(env));
    return a.totalCents - a.commissionCents;
  };
  const heldBuyable = buyable.filter((r) => r.held);
  if (heldBuyable.length) {
    const refused = await heldCartLinesRefused(db, heldBuyable.map((r) => ({ key: r.base.instanceId, sellerId: r.template.seller_id, shareCents: heldShare(r) })), heldMaxDays(env));
    for (const r of heldBuyable) if (refused.has(r.base.instanceId)) r.error = new HttpError(HELD_CAP_MESSAGE, 403, { code: ERROR_CODES.HELD_CAP_REACHED });
  }
  // #5784: the lines as judged, for a caller that asks (the quote's tab offer reads the products without looking them up again).
  if (report) report.judged = resolved.map((r) => ({ ok: !r.error && !r.changed, template: r.template ?? null, paysWithCard: r.paysWithCard, held: r.held === true, quantity: r.base.quantity }));
  const priced = resolved.map((r) => {
    if (r.error) return { ...r.base, status: statusFor(r.error), code: r.error.code, message: r.error.message, shipping: null };
    const amounts = computePurchaseAmounts(r.template, { quantity: r.base.quantity }, null, { fixedCents: r.shippingCents, enabled: shippingOn }, commissionRatesFor(env));
    const common = {
      ...r.base,
      productName: r.template.name,
      templateId: r.template.template_id, productKind: r.template.category ?? null, // #5804: for the confirmation after a cart goes on the tab
      sellerId: r.template.seller_id ?? null,
      unitPriceCents: r.template.price_cents,
      // The goods; the shipping is the seller's `shippingCents` below. (`listedCents` is `totalCents` here until the price model, #5809; under
      // it the line reads what it would cost by card alone, and the seller's shipping amount is the part of that which is shipping.)
      // A line the checkout takes with no payment is never priced by card, so its goods stay 0 under the model too.
      lineTotalCents: (amounts.bankPriceModel && r.paysWithCard === false && r.template.price_cents === 0 ? amounts.totalCents : amounts.listedCents) - amounts.shippingCents,
      ...(amounts.bankPriceModel ? { lineBankCents: amounts.totalCents } : {}), // #5809: what the line costs by bank, shipping included
      commissionCents: amounts.commissionCents, // #4603: on the full amount charged, shipping included, as the purchase takes it
      paysWithCard: r.paysWithCard,
      requiresShippingAddress: requiresShippingAddress(r.template),
    };
    // #5784: an admin's test purchase says so on its line, with why (the seller's payouts), and is counted in no total below.
    if (isTestCartLine(common)) Object.assign(common, { testPurchase: true, payoutsState: r.payoutsState ?? 'none' });
    return r.changed
      ? { ...common, status: 'price_changed', code: ERROR_CODES.PRICE_CHANGED, previousUnitPriceCents: r.expected, shippingCentsOfLine: r.shippingCents }
      : { ...common, status: 'ok', shippingCentsOfLine: r.shippingCents, amounts };
  });

  // Only lines that can be bought count toward the totals; a line that cannot is still listed, with its status.
  const bySeller = new Map();
  for (const line of priced) {
    if (line.status !== 'ok' || line.testPurchase === true) continue; // #5784: a test purchase charges nothing
    const key = line.sellerId ?? '';
    if (!bySeller.has(key)) bySeller.set(key, { sellerId: line.sellerId, goodsCents: 0, commissionCents: 0, lineCount: 0, shippingCents: 0 });
    const group = bySeller.get(key);
    group.goodsCents += line.lineTotalCents;
    group.commissionCents += line.commissionCents;
    group.lineCount += 1;
    group.shippingCents += line.shippingCentsOfLine;
  }
  const sellers = [...bySeller.values()];
  const goodsCents = sellers.reduce((sum, s) => sum + s.goodsCents, 0);
  const shippingCents = sellers.reduce((sum, s) => sum + s.shippingCents, 0);
  // #5809: under the price model (BANK_PRICE_MODEL_ENABLED, off) a cart is one payment with one flat 30 cents, so by card it costs less than
  // its lines read one by one. `totalCents` stays what a card pays before any tax; `linesCents` is the lines as they read alone,
  // `oneChargeDiscountCents` the difference (the cart's "One card charge per payment" line), and `bankTotalCents` the cart by bank.
  // The split is the one the checkout charges by (cardPartsOfPayment), over the lines the checkout pays for: a line it takes with no
  // payment (isFreeCartLine) is in no payment, whatever shipping amount the quote shows beside it, so the Total is the charge.
  const rates = commissionRatesFor(env);
  let modelTotals = null;
  if (rates.bankPriceModel) {
    const paying = priced.filter((line) => line.status === 'ok' && !isNoCardCartLine(line));
    const bankTotalCents = paying.reduce((sum, line) => sum + line.amounts.totalCents, 0);
    const cardTotalCents = bankTotalCents + cardPartsOfPayment(rates, paying.map((line) => line.amounts), paying.map((line) => line.instanceId)).reduce((sum, cents) => sum + cents, 0);
    const linesCents = paying.reduce((sum, line) => sum + line.amounts.listedCents, 0);
    modelTotals = { totalCents: cardTotalCents, linesCents, oneChargeDiscountCents: linesCents - cardTotalCents, bankTotalCents };
  }
  return {
    // #5138: an ok line also carries its own share of the shipping (display only: the amount charged is the totals below), so the leaf can show each
    // shipped line with its shipping in it and the lines add up to the Total.
    lines: priced.map(({ shipping, shippingCentsOfLine, amounts, ...line }) => (line.status === 'ok' && shippingCentsOfLine > 0 ? { ...line, lineShippingCents: shippingCentsOfLine } : line)),
    sellers,
    totals: { goodsCents, shippingCents, totalCents: goodsCents + shippingCents, ...modelTotals },
    // Every line can be bought and there is something to buy; paying (#4614) refuses anything less.
    payable: priced.length > 0 && priced.every((l) => l.status === 'ok'),
  };
}

// GET /api/basket/quote[?expected=<instanceId>:<unitPriceCents>&...][&country=US[&zip=97201]][&priceForMe=1]  (#4812: the destination country, for shipping; #4603: the ZIP, for regional amounts)
//
// #4970: with `?priceForMe=1` (the Basket leaf) and shipping costs switched on, the quote is priced for the signed-in buyer's own
// saved address, the one the address step starts on (the same choice as the product card's price, #4958), so Total and Pay are the one
// price, shipping included, that the payment sheet and the order carry. It also says `shippingIncluded` (shipping is in the figures) or
// `needsDestination` (something in the basket is shipped and there is no usable destination: the buyer has no saved address, or a shipped
// line is not sent to the one the address step starts on, which the checkout would refuse; the figures are then not a final amount).
// Only those two booleans come back, never the address. With the switch off, or without `priceForMe`, the
// answer is exactly what it was before.
export async function handleBasketQuote(request, env) {
  const db = env.DB;
  const user = await requireVerifiedSession(request, db);
  await checkRateLimit(db, `basket-quote:${user.user_id}`, BASKET_QUOTE_RATE_LIMIT_MAX);
  const expected = new Map();
  for (const entry of new URL(request.url).searchParams.getAll('expected').slice(0, 20)) {
    const at = entry.lastIndexOf(':');
    const cents = Number(entry.slice(at + 1));
    if (at > 0 && Number.isInteger(cents) && cents >= 0) expected.set(entry.slice(0, at), cents);
  }
  const { results } = await db.prepare(
    'SELECT instance_id, quantity FROM basket_lines WHERE user_id = ? ORDER BY added_at ASC, instance_id',
  ).bind(user.user_id).all();
  const country = (new URL(request.url).searchParams.get('country') || '').trim().toUpperCase();
  // #4603 (slice 4): the ZIP, for a seller's regional amounts inside the United States (ignored for anywhere else).
  const zip = (new URL(request.url).searchParams.get('zip') || '').trim().slice(0, 20);
  let destinationCountry = /^[A-Z]{2}$/.test(country) ? country : null;
  let destinationZip = zip || null;
  const priceForMe = new URL(request.url).searchParams.get('priceForMe') === '1' && shippingCostsEnabled(env);
  if (priceForMe && !destinationCountry) {
    // No country filter: the address step of a basket starts on the default address, else the first saved one (shared choice).
    const where = await startingAddressPriceFieldsFor(db, user.user_id, null);
    if (where) { destinationCountry = where.country; destinationZip = where.postalCode; }
  }
  const report = {};
  const quote = await priceBasket(env, user, results, expected, destinationCountry, destinationZip, report);
  // #5140: with the payment switch on the cart says so, and the leaf then asks pay-ways before paying. Nothing is added while it is
  // off, so the answer is what it always was and the page never asks a route that would answer 404.
  // #5784: while tabs are on (off today), a cart too small for a card, of products a tab takes, says what its pay button will do (`tabOffer`,
  // the product quote's own shape: worker/lib/tab-offer.js). Nothing is added otherwise, so the answer is what it always was.
  const tabOffer = quote.payable && Array.isArray(report.judged) && report.judged.every((line) => line.ok)
    ? await tabOfferForCartLines(env, db, { userId: user.user_id, lines: report.judged })
    : null;
  const choice = { ...(paymentChoiceEnabled(env) ? { choosesHowToPay: true } : {}), ...(tabOffer ? { tabOffer } : {}) };
  if (!priceForMe) return json({ ...quote, ...choice });
  const shipped = quote.lines.some((line) => line.status === 'ok' && line.requiresShippingAddress);
  return json({ ...quote, ...choice, shippingIncluded: quote.totals.shippingCents > 0, needsDestination: (shipped && !destinationCountry) || report.cannotShipThere === true });
}
