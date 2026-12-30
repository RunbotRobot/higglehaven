// #4614 (Basket 4/7, part of #4604, under #4394): paying a basket. ONE PaymentIntent on the platform's own account
// takes the whole total; every line is recorded as an ordinary purchase; then one Transfer per seller moves that
// seller's share (price minus the commission) out of the charge. A basket cannot use the one-product destination charge
// (`transfer_data`), which pays exactly one seller. The design is on #4604.
//
// This piece is behind `BASKET_CHECKOUT_ENABLED` (off unless the variable is the string "true") because a basket line is
// not yet handled by refunds, disputes and payout requests (#4616). Nothing in the app calls the route yet (#4615).
//
// The PaymentIntent carries only `basketOrderId`; what it pays for is the order's own snapshot in the database.
// Finalize (the buyer's call and the payment webhook share it) is idempotent line by line: a line already recorded is
// skipped, so a redelivery or a second caller completes what is missing and nothing is recorded twice. A failure
// throws, so the webhook is redelivered; nothing is lost and nothing is double-credited.
import { json, HttpError, ERROR_CODES } from './http.js';
import { orderCodeFor, stampOrderCode } from './order-code.js'; // #5187
import { checkRateLimit } from './rate-limit.js';
import { requireVerifiedSession } from './auth.js';
import { getOrCreateBuilderForUser } from './builder-profile.js';
import { priceBasket, shippingAmountsFor, basketShippingShares, isNoCardCartLine } from './basket-quote.js';
import { shippingAddressForPurchase, isDigitalGoodTemplate } from './shipping-address.js';
import { taxForPurchase } from './sales-tax-checkout.js'; // #5114
import { createBasketOrder, findPendingBasketOrderForLines, attachBasketPaymentIntent, cancelPendingBasketOrder, getBasketOrder, markBasketOrderPaid, paidFromEarnings, BANK_ORDER_WINDOW_MS, BASKET_RETRY_WINDOW_MINUTES } from './basket-orders.js';
import { settleEarlierBankPaymentsFor, assertNoUnsettledBankReturn, bankOfferFor } from './bank-payment-guard.js'; // #5140, #5141
import {
  resolvePurchaseTarget, assertAboveCardMinimum, computePurchaseAmounts, commissionRatesFor, paymentChoiceFor, shippingCostsEnabled, resolveFinalizeBuilderId, writePurchaseRow, writeNoCardPurchase, writeOrphanedPurchaseRow,
  purchaseFromRow, paymentChoiceEnabled, requestedPaymentMethod, bankNotOfferedError, finalizeSucceededPaymentIntent,
} from './purchase-creation.js';
import { bankPaymentAvailable } from '../../shared/payment-price.js'; // #5140
import { cardPartsOfPayment, bankPriceModelEnabled, belowBankMinimumFields } from './bank-price-amounts.js'; // #5139, #5809, #5812
import { isOnceOnlyCategory } from './basket.js'; // #5256, #5810
import { completeTabSettlement, tabToCarry, holdTabForOrder, releaseTabOfClosedOrder } from './tab-settle.js';
import { tabPurchasesEnabled } from './tab-state.js'; // #5784
import { putProductsOnTab } from './tab-buy.js'; // #5784
import { stripeConfigured, stripeRequest, sendEmail } from '../index.js';
import { basketReceiptMessage } from './email-layout.js';
import { isUserSuspended } from './account-moderation.js';
import { clawBackPurchaseCommission } from './purchase-lifecycle.js';
import { sendEarningsRefundOnce, earningsRefundMessage } from './earnings-refund.js'; // #5924 leaf 3
import { heldCartLinesRefused } from './held-sales.js'; // #5272
import { heldMaxDays } from './held-sales-state.js';
import { sellerSpendEarningsEnabled } from './seller-spend-earnings.js'; // #5924
import { payCartFromEarnings, assertNoOpenEarningsOrder, earningsOfferFor } from './earnings-checkout.js'; // #5924

const BASKET_CHECKOUT_RATE_LIMIT_MAX = 10;

export function basketCheckoutEnabled(env) {
  return env.BASKET_CHECKOUT_ENABLED === 'true';
}

// GET /api/basket-config (#4664): public, no session. The one switch the checkout reads, as a boolean, so the client
// draws nothing for a basket until it can be paid for ("a control is not drawn for a person it can only refuse").
// #5143: `paymentChoice` is the payment switch, read by the same one request every page already makes, so that what the app
// says a refund returns (the payment sheet's note and the Refund policy window) is the wording in force and changes the
// moment the switch does. The About page says as much to anyone, so it gives nothing away.
export function handleBasketConfig(env) {
  // #5812: `bankPriceModel` says the two-price model is on (Sell then draws two price fields). False until the owner's yes.
  // #6031: `promptBuild` says Build's Prompt entry can be answered: the image provider's key is set on this Worker (the same test
  // the concept-image route makes). Build leaves the entry out while it is false, so nobody types a prompt that can only be refused.
  return json({ checkoutEnabled: basketCheckoutEnabled(env), paymentChoice: paymentChoiceEnabled(env), bankPriceModel: bankPriceModelEnabled(env), promptBuild: !!env.OPENAI_API_KEY });
}

// The part of paying a cart that comes before any price: the switch, the session, the cart's lines, and the same judgment
// the cart quote shows (every line must be buyable at the price on the screen, or nothing is charged and each line says
// why; never a partial charge). Shared by the checkout and by the route that prices the cart both ways (#5140).
async function readCartForPayment(request, env, rateLimitName = 'basket-checkout') {
  const db = env.DB;
  if (!basketCheckoutEnabled(env)) throw new HttpError('Not found', 404);
  const user = await requireVerifiedSession(request, db);
  await checkRateLimit(db, `${rateLimitName}:${user.user_id}`, BASKET_CHECKOUT_RATE_LIMIT_MAX);
  let input = {};
  try { input = await request.json(); } catch { input = {}; }
  if (!input || typeof input !== 'object') input = {};
  const buyerBuilder = await getOrCreateBuilderForUser(db, user);
  const { results: basketLines } = await db.prepare(
    'SELECT instance_id, quantity FROM basket_lines WHERE user_id = ? ORDER BY added_at ASC, instance_id',
  ).bind(user.user_id).all();
  if (!basketLines.length) throw new HttpError('Your cart is empty.', 400, { code: ERROR_CODES.NOT_FOR_SALE });
  const expected = new Map(Object.entries(input.expected && typeof input.expected === 'object' ? input.expected : {})
    .filter(([, cents]) => Number.isInteger(cents)));
  const quote = await priceBasket(env, user, basketLines, expected);
  if (!quote.payable) {
    throw new HttpError('Some products in your cart cannot be bought right now. You were not charged.', 409, { code: ERROR_CODES.NOT_FOR_SALE, lines: quote.lines });
  }
  // #5769: a line priced 0 from a real seller moves no money, so it never reaches a payment: it is taken with no card (written as an order of its
  // own) and a cart that mixes free and priced lines charges only the priced ones. Any other line that cannot be paid by card still stops the cart.
  // #5784: and an admin's test purchase of a priced product (a seller whose payouts are not finished) is taken the same way; it was Buy's alone.
  const isFree = isNoCardCartLine; // the one rule, shared with the quote (#5809)
  if (!quote.lines.every((l) => l.paysWithCard || isFree(l))) {
    throw new HttpError('Your cart has a product that cannot be paid for with a card. You were not charged.', 409, { code: ERROR_CODES.NOT_FOR_SALE, lines: quote.lines });
  }
  const freeIds = new Set(quote.lines.filter(isFree).map((l) => l.instanceId));
  const freeLines = basketLines.filter((l) => freeIds.has(l.instance_id));
  const payableLines = basketLines.filter((l) => !freeIds.has(l.instance_id));
  if (payableLines.length && !stripeConfigured(env)) throw new HttpError('Stripe payments are not configured on this server yet.', 503, { code: ERROR_CODES.PAYMENTS_UNAVAILABLE });
  // taxMemo: one rate lookup per distinct address for the whole request, however many times the cart is priced (#5140: pay-ways prices it twice).
  return { db, user, input, buyerBuilder, basketLines: payableLines, freeLines, taxMemo: new Map() };
}

// #5769: the free lines of a cart, each recorded as an order of its own through the no-card write Buy uses, then taken out of the cart. A total of 0 never
// reaches a payment provider. A line refused here (sold out, already owned) throws before anything after it is written; the ones before it stay taken.
export async function takeFreeCartLines(env, { db, user, input, buyerBuilder, freeLines }) {
  const purchases = [];
  for (const line of freeLines) {
    const { instance, template, landlet, paysWithCard } = await resolvePurchaseTarget(env, db, user, line.instance_id, null, { allowHeld: false });
    // #5784: looked at afresh, it must still be a line that takes no card. One that changed since the cart was judged (a price put on a
    // free product, a seller whose payouts were just finished) is never written as an order nobody paid for.
    if (paysWithCard !== false) throw new HttpError(`"${template.name}" changed while you were paying. You were not charged. Look at your cart and try again.`, 409, { code: ERROR_CODES.PRICE_CHANGED });
    const shippingAddress = shippingAddressForPurchase(template, input);
    const response = await writeNoCardPurchase(env, { instance, template, landlet, buyerBuilder, input: { quantity: line.quantity, idempotencyKey: undefined }, shippingAddress });
    const body = await response.json();
    purchases.push(body.purchase);
    await db.prepare('DELETE FROM basket_lines WHERE user_id = ? AND instance_id = ?').bind(user.user_id, line.instance_id).run();
  }
  return purchases;
}

// Every line of the cart, snapshotted from a fresh look at it and priced for `method` ('card' or 'bank'; the method only
// matters with the payment switch on). Returns the lines as the order records them and the address the order ships to.
// #5814: under the price model, the bank prices a carried tab adds to a card payment of the cart (0 before the model, and with no tab).
function carriedTabBankCents(env, carry) {
  return carry && bankPriceModelEnabled(env) ? carry.bankCents : 0;
}

// `tabBankCents` (#5814): what the shopper's tab holds when this card payment carries it, under the price model. The card total is then that
// of the cart and the tab together, and the cart's lines carry all of what the card adds.
// Exported for a cart paid from earnings (worker/lib/earnings-checkout.js, #5924), which is priced as a bank payment by this same function.
export async function priceCartLines(env, { db, user, input, buyerBuilder, basketLines, taxMemo }, method = 'card', { tabBankCents = 0 } = {}) {
  // Snapshot every line from a fresh look at it (the same shared function the quote used), so the order records what is
  // charged. The address is checked for each shipped product before any card is touched.
  const lines = [];
  let shippingAddress = null;
  const looked = [];
  for (const basketLine of basketLines) {
    const { instance, template, landlet, seller, held } = await resolvePurchaseTarget(env, db, user, basketLine.instance_id, null, { allowHeld: true }); // #5272: `held`
    // #4672: a basket holds several products, so a refusal for the address names the one it is about.
    let address;
    try {
      address = shippingAddressForPurchase(template, input);
    } catch (error) {
      if (error instanceof HttpError && typeof error.message === 'string' && error.message.startsWith('This product ')) {
        throw new HttpError(`"${template.name}" ${error.message.slice('This product '.length)}`, error.status, { code: error.code });
      }
      throw error;
    }
    if (address) shippingAddress = address;
    // #5810: an avatar or an animation is bought once. The cart's quote already refuses more than one of it (#5256); said here too, so a
    // product bought alone as a cart of one, which has no quote before it, is held to the same rule before any payment.
    if (isOnceOnlyCategory(template.category) && basketLine.quantity > 1) {
      throw new HttpError('An avatar or an animation is bought once, so only one of it can be bought. You were not charged.', 409, { code: ERROR_CODES.NOT_FOR_SALE });
    }
    looked.push({ basketLine, instance, template, landlet, seller, address, held: held === true });
  }
  // #4951: shipping is one amount for each seller (the seller's largest per-item amount for the first item, their
  // "each additional product" amount for the rest), split across that seller's lines by the same function the quote reads,
  // so the charge is the quote. A digital good has no address and so no shipping; with the switch off every share is 0.
  const shareInputs = looked.map(({ basketLine, template, address }) => ({
    sellerId: template.seller_id ?? null,
    key: basketLine.instance_id, // #4982: breaks an exact tie so basket order never decides the split
    quantity: basketLine.quantity,
    ...shippingAmountsFor(template, address?.country ?? null, shippingCostsEnabled(env), address?.postalCode ?? null),
  }));
  const shares = basketShippingShares(shareInputs);
  // #5114: each line is taxed by its own delivery address (a digital good by the buyer's saved address, else the one ZIP they type), and the
  // cart is one charge for the sum. Null per line while SALES_TAX_ENABLED is off; a line whose tax cannot be worked out refuses the whole cart
  // before any card ("You were not charged"). Tax is never part of what the commission, the shares or a seller's Transfer are taken on.
  const taxes = [];
  for (const { template, address } of looked) {
    taxes.push(await taxForPurchase(env, db, { userId: user.user_id, isDigitalGood: isDigitalGoodTemplate(template), shippingAddress: address, input, memo: taxMemo }));
  }
  // #5139: a cart is one payment, so with the payment switch on the card companies' charge is worked out once on the cart's
  // card total (the sum of the prices shown) and split over the lines; each line's shares are then taken on its price net of
  // its part of the charge. With the switch off `paymentChoiceFor` gives null and every line is priced exactly as before.
  // #5140: paying by bank takes that same charge off: each line is not charged its part of it (its bank discount), and its
  // shares are taken on the same net price as by card, so every seller is sent what a card payment sends them.
  const priceLine = ({ basketLine, template }, i, payment = null) => computePurchaseAmounts(
    template, { quantity: basketLine.quantity }, buyerBuilder.label, { fixedCents: shares[i], enabled: shippingCostsEnabled(env) }, commissionRatesFor(env), payment, taxes[i],
  );
  // #5809: under the price model (BANK_PRICE_MODEL_ENABLED, off) the cart's card total is worked out once on the sum of its lines'
  // bank prices and what it adds is split by bank price; cardPartsOfPayment gives each line's part under whichever model is in force.
  const cardParts = paymentChoiceFor(env, 'card')
    ? cardPartsOfPayment(commissionRatesFor(env), looked.map((entry, i) => priceLine(entry, i)), looked.map((entry) => entry.basketLine.instance_id),
      { alsoCollectedCents: method === 'card' ? tabBankCents : 0 })
    : null;
  looked.forEach((entry, i) => {
    const { instance, template, landlet } = entry;
    const amounts = priceLine(entry, i, cardParts ? paymentChoiceFor(env, method, cardParts[i]) : null);
    lines.push({
      instanceId: instance.instance_id,
      templateId: template.template_id,
      sellerId: template.seller_id ?? null,
      landletOwnerBuilderId: landlet.owner_builder_id,
      productName: template.name,
      buyerLabel: amounts.buyerLabel,
      quantity: amounts.quantity,
      unitPriceCents: amounts.unitPriceCents,
      totalCents: amounts.totalCents,
      shippingCents: amounts.shippingCents, // #4812
      // #4982: kept so a refund of one line can re-split the seller's shipping over the lines that remain.
      shippingFirstCents: shareInputs[i].firstCents,
      shippingAdditionalCents: Number.isInteger(shareInputs[i].additionalCents) ? shareInputs[i].additionalCents : shareInputs[i].firstCents,
      commissionCents: amounts.commissionCents,
      builderShareCents: amounts.builderShareCents,
      builderShareUnits: amounts.builderShareUnits, // #5248: the exact share, locked into the line like its other amounts
      taxCents: amounts.taxCents, taxRateBps: amounts.taxRateBps, taxLocationCode: amounts.taxLocationCode, // #5112: the sales tax, locked into the line (0 and NULL until the cart passes a rate)
      platformShareCents: amounts.platformShareCents,
      // #5809, #5810: under the price model, the seller's and higglehaven's exact shares (absent before it), stored on the line.
      ...(amounts.bankPriceModel ? { sellerShareUnits: amounts.sellerShareUnits, platformShareUnits: amounts.platformShareUnits } : {}),
      // #5139: how the line was priced (a card, nothing on top, nothing off while the payment switch is off).
      paymentMethod: amounts.paymentMethod, cardChargeCents: amounts.cardChargeCents, bankDiscountCents: amounts.bankDiscountCents,
      chargeCents: amounts.chargeCents,
      isDigitalGood: isDigitalGoodTemplate(template), // #4739
      isAvatarCategory: template.category === 'avatar',
      isAnimationCategory: template.category === 'animation',
      // #5272: sold as a held sale (the seller's payout set-up is not complete): stored on the order's line and read at finalize.
      held: entry.held,
    });
  });
  // #5272: a seller's held lines in this cart are counted together against their caps, on the amounts about to be charged; a cart
  // with a line there is no room for is refused before any payment, naming the product.
  const heldLines = lines.filter((line) => line.held);
  if (heldLines.length) {
    const refused = await heldCartLinesRefused(db, heldLines.map((line) => ({ key: line.instanceId, sellerId: line.sellerId, shareCents: line.totalCents - line.commissionCents })), heldMaxDays(env));
    const first = heldLines.find((line) => refused.has(line.instanceId));
    if (first) throw new HttpError(`"${first.productName}" cannot be bought right now: its seller has reached the most they can sell before setting up payouts. You were not charged.`, 403, { code: ERROR_CODES.HELD_CAP_REACHED });
  }
  return { lines, shippingAddress };
}

// POST /api/basket/pay-ways { shippingAddress?, expected?, taxZip? } (#5140). What this cart costs each way, so the payment
// sheet can offer the choice before any payment exists: the same body the checkout takes, priced by the same function, and
// nothing is created or charged. 404 while the payment switch (or cart checkout) is off, so the client draws no choice it
// cannot honour. `card.totalCents` and `bank.totalCents` are what each would be charged (shipping and tax included);
// `bank.savingCents` is what paying by bank takes off, which is exactly what the card companies charge on this payment
// (#5809: under the price model, the part of their charge that a card adds to it: the card total less the bank prices);
// `bank.offered` is false when the bank total is under a bank payment's minimum, and (#5141) after a returned payment that is
// not settled, with `bank.notOfferedReason: 'returned_payment'`.
export async function handleBasketPayWays(request, env) {
  if (!paymentChoiceEnabled(env)) throw new HttpError('Not found', 404);
  const cart = await readCartForPayment(request, env, 'basket-pay-ways'); // its own allowance, so looking does not use up paying's
  if (!cart.basketLines.length) throw new HttpError('Nothing in your cart needs paying for. You were not charged.', 409, { code: ERROR_CODES.NOT_FOR_SALE }); // #5769: free lines only
  const sum = (lines, key) => lines.reduce((total, line) => total + (line[key] || 0), 0);
  const carry = await tabToCarry(env, cart.db, cart.user.user_id, 'card'); // #5135: a card payment carries the shopper's tab, a bank payment never does
  const carried = carry && carry.tab.state !== 'charging' ? carry : null;
  const card = await priceCartLines(env, cart, 'card', { tabBankCents: carriedTabBankCents(env, carried) }); // #5814
  const bank = await priceCartLines(env, cart, 'bank');
  const bankTotalCents = sum(bank.lines, 'chargeCents');
  const tabCents = carried ? carried.owedCents : 0;
  const heldLine = bank.lines.some((line) => line.held);
  const bankOffer = await bankOfferFor(cart.db, cart.user.user_id, bankPaymentAvailable(bankTotalCents) && !heldLine); // #5141: as for one product
  // #5924: whether this cart can be paid for from the buyer's own seller earnings (absent while that switch is off, and for an account that has never sold).
  const earnings = await earningsOfferFor(env, cart.db, cart.user, { bankTotalCents, taxCents: sum(bank.lines, 'taxCents'), heldLine });
  return json({
    ...(earnings ? { earnings } : {}),
    card: { totalCents: sum(card.lines, 'chargeCents') + tabCents, taxCents: sum(card.lines, 'taxCents'), ...(tabCents > 0 ? { tabCents } : {}) },
    bank: {
      // #5272: a cart with a held line is paid by card only, as one held product is (a bank payment has no order for days, and the caps count orders).
      ...bankOffer,
      ...(heldLine ? {} : belowBankMinimumFields(env, bankOffer, bankPaymentAvailable(bankTotalCents))), // #5813: why a cart under the bank minimum is card only
      totalCents: bankTotalCents,
      savingCents: sum(bank.lines, 'bankDiscountCents'),
      taxCents: sum(bank.lines, 'taxCents'),
    },
    shippingCents: sum(card.lines, 'shippingCents'),
  });
}

// POST /api/basket/checkout { shippingAddress?, expected?: { <instanceId>: <unitPriceCents> }, paymentMethod?: 'card' | 'bank' }
// #5140: `paymentMethod` is a card unless it says `bank`, which is refused (`bank_not_offered`, nothing charged) unless the
// payment switch is on and the bank total reaches a bank payment's minimum.
export async function handleBasketCheckout(request, env) {
  const cart = await readCartForPayment(request, env);
  // #5924: `paymentMethod: 'earnings'` pays the cart from the buyer's own seller earnings. Only while that switch is on; with it off the
  // value is refused below like any other that is not a card or a bank.
  const fromEarnings = cart.input.paymentMethod === 'earnings' && sellerSpendEarningsEnabled(env);
  const method = fromEarnings ? 'bank' : requestedPaymentMethod(env, cart.input);
  // #5769: a cart of only free lines is done once they are taken (nothing to pay, no payment sheet).
  if (!cart.basketLines.length) return json({ requiresPayment: false, purchases: await takeFreeCartLines(env, cart) });
  if (fromEarnings) return json(await payCartFromEarnings(env, cart));
  // #5784: `payOnTab: true` is the cart's own way onto the tab (#5135), which is what Buy does for one small product. 404 while tabs are off.
  if (cart.input.payOnTab === true) return json(await putCartOnTab(env, cart));
  return json(await startCartPayment(env, cart, method));
}

// #5784: a cart too small for a card, of products a tab takes, bought on the shopper's tab: the same function a Buy of one such product runs
// (worker/lib/tab-buy.js), with the cart's lines as its products. Together they go on the tab (each is the shopper's at once and leaves the cart;
// nothing is charged), or together they collect it in one payment on the saved card. Everything is recomputed here from the live cart, tab and
// card; the quote's `tabOffer` is advisory. A line that is not one unit of a product bought by card (a held sale, a quantity) is not a tab's.
// The cart's free lines are taken only once every priced line is the shopper's, so a refusal never leaves the cart half taken unsaid.
async function putCartOnTab(env, cart) {
  if (!tabPurchasesEnabled(env)) throw new HttpError('Not found', 404);
  const { db, user, input, buyerBuilder, basketLines } = cart;
  const entries = [];
  for (const line of basketLines) {
    const { instance, template, landlet, paysWithCard, held } = await resolvePurchaseTarget(env, db, user, line.instance_id, null, { allowHeld: true });
    if (paysWithCard !== true || held === true || line.quantity !== 1) throw new HttpError('This cart cannot go on a tab.', 400, { code: ERROR_CODES.TAB_NOT_AVAILABLE });
    entries.push({ instance, template, landlet });
  }
  const out = await putProductsOnTab(env, db, { user, buyerBuilder, entries, input, fromCart: true, taxMemo: cart.taxMemo });
  const freeTaken = cart.freeLines.length && !out.tab.remaining ? await takeFreeCartLines(env, cart) : [];
  return { requiresPayment: false, tab: out.tab, ...(freeTaken.length ? { freePurchases: freeTaken } : {}) };
}

// #5810 (leaf 4 of #5795, slice b): one product bought alone, under the price model, is paid for and finished as a cart of one.
// Before the model it is a destination charge, whose seller amount is fixed before the shopper pays; the seller's carry
// (worker/lib/seller-carry.js) is decided when the payment is finished, so under the model the one product takes the cart's path:
// one charge on the platform, then a Transfer to its seller. Nothing of the shopper's own cart is read or needed: the "cart" is
// this one product at this quantity, judged and priced by the same functions, so every rule a cart line has (the address, the
// minimums, a bank payment, a held sale, the price in the world for one product alone) is the rule this purchase has, and the
// payment is finished, transferred, retried, refunded and swept by the code that does those things for a cart ("One model, not
// a hybrid"). Called only while the model is on (worker/lib/purchase-creation.js); with it off Buy is exactly what it was.
// Answers what Buy's own start answers (`chargeCents` is what the sheet charges), plus the order's id.
export async function startOneProductAsCart(env, { user, buyerBuilder, input, instanceId, quantity }) {
  if (!stripeConfigured(env)) throw new HttpError('Stripe payments are not configured on this server yet.', 503, { code: ERROR_CODES.PAYMENTS_UNAVAILABLE });
  const cart = { db: env.DB, user, input, buyerBuilder, basketLines: [{ instance_id: instanceId, quantity }], freeLines: [], taxMemo: new Map() };
  const started = await startCartPayment(env, cart, requestedPaymentMethod(env, input));
  return json({ ...started, chargeCents: started.totalCents });
}

// Everything of paying a cart after its lines are known: pricing, the tab it may carry, the minimums, the payment that may be handed
// back, the order and its one PaymentIntent. Returns the answer's fields.
async function startCartPayment(env, cart, method) {
  const { db, user, input, buyerBuilder } = cart;
  // #5924: a payment from this account's earnings whose outcome is not known yet is settled first; unless it turns out never to have been
  // made, this payment is refused, so nothing is paid for twice. Nothing is read while that switch is off.
  await assertNoOpenEarningsOrder(env, db, user.user_id);
  // #5135: a card payment carries what the shopper owes on their tab (the product is already theirs; this is its money). The tab's lines join the
  // order as extra lines and the tab goes to `charging` on this order, so the one payment collects it and the ordinary finalize settles it. A tab
  // already held by a sheet the shopper opened earlier is only matched against that sheet (below), never carried by a second order.
  const carry = await tabToCarry(env, db, user.user_id, method);
  // #5814: under the price model the tab changes what the card adds to the cart (one card total for both), so the cart is priced with it.
  const tabBankCents = carriedTabBankCents(env, carry);
  const priced = await priceCartLines(env, cart, method, { tabBankCents });
  let cartLines = priced.lines;
  const { shippingAddress } = priced;
  let lines = carry ? [...cartLines, ...carry.lines] : cartLines;
  // The whole cart is one payment (the card charge and the tax included), and (#5814) what a carried tab owes for orders already written.
  const cartChargeCents = lines.reduce((sum, line) => sum + line.chargeCents, 0) + (carry ? carry.collectedCents : 0);
  if (method === 'bank') {
    if (cartLines.some((line) => line.held)) throw bankNotOfferedError(); // #5272: a held sale is paid by card only (#5561)
    if (!bankPaymentAvailable(cartChargeCents)) throw bankNotOfferedError(); // the one rule, as for one product (assertBankOffered)
    await assertNoUnsettledBankReturn(db, user.user_id); // #5141: off for an account whose bank returned an earlier payment
  } else {
    assertAboveCardMinimum(cartChargeCents); // #5135
  }
  // #5769: the priced lines passed every check above (address, minimum, bank); only now are the free lines of a mixed cart taken, so a refusal never
  // leaves some of the cart taken and the shopper told nothing happened.
  // #5814: taken once, at the point the payment is certain to be handed to the shopper: just before an earlier payment is handed back, or once
  // this order holds whatever tab it carries. Taking them before the hold left them taken when the hold was refused and the shopper was told
  // to try again.
  let freeField = {};
  const takeFree = async () => {
    const freeTaken = cart.freeLines.length ? await takeFreeCartLines(env, cart) : [];
    freeField = freeTaken.length ? { freePurchases: freeTaken } : {}; // #5784: so the page can celebrate them with the paid ones
  };
  // #4789: a double tap, or a retry after a response that never arrived, is handed the payment it already started
  // while that one can still be paid, rather than a second order and a second PaymentIntent. Any trouble finding or
  // reading it falls through to starting a new one, exactly as before.
  const shippingJson = shippingAddress ? JSON.stringify(shippingAddress) : '';
  const linesShippingCents = lines.reduce((sum, l) => sum + (l.shippingCents || 0), 0); // #4812: the part of the total that is shipping
  // #5116: and the part that is sales tax. The cart's own lines only: a carried tab's tax is inside the tab's own figure (`tabCents`), which is
  // what the shopper already owes, so the sheet's tax line and its tab line never count the same cents twice.
  let linesTaxCents = cartLines.reduce((sum, l) => sum + (l.taxCents || 0), 0);
  // #5140: which kind of payment this is and what paying by bank took off, so the sheet shows a card field or collects a bank
  // account. Sent only with the payment switch on, so the answer is what it always was while it is off.
  const paidHow = paymentChoiceEnabled(env) ? { paymentMethod: method, bankDiscountCents: lines.reduce((sum, l) => sum + (l.bankDiscountCents || 0), 0) } : {};
  // #5140: a bank order waiting on its bank account being confirmed can be days old, so a shopper who comes back to finish
  // paying by bank is handed that payment for as long as it is kept; a card order is matched for minutes, as before.
  const existing = await findPendingBasketOrderForLines(env, {
    userId: user.user_id, lines, windowMinutes: method === 'bank' ? BANK_ORDER_WINDOW_MS / 60000 : BASKET_RETRY_WINDOW_MINUTES,
  }).catch(() => null);
  // #5140: nothing in this cart may be paid for twice. A bank payment the shopper started earlier for any of these products
  // is either still being set up, in which case starting a payment now replaces it (it is cancelled at Stripe, unless it is
  // the very payment about to be handed back), or already on its way or arrived, in which case this checkout is refused.
  // The rules are shared with one product's purchase (worker/lib/bank-payment-guard.js), and cover that purchase's
  // unfinished bank payments for these same products too; an avatar or an animation is matched as the product, wherever it
  // was placed, because a buyer owns it only once.
  await settleEarlierBankPaymentsFor(env, {
    userId: user.user_id,
    things: cartLines.map((line) => ({ instanceId: line.instanceId, templateId: line.templateId, ownedOnce: line.isAvatarCategory || line.isAnimationCategory })),
    keepOrderId: existing?.basketOrderId ?? null,
    finalize: (paymentIntent) => finalizeSucceededPaymentIntent(env, paymentIntent), // makes the orders and closes the waiting row
  });
  if (existing) {
    const reusable = await stripeRequest(env, 'GET', `payment_intents/${encodeURIComponent(existing.paymentIntentId)}`).catch(() => null);
    if (reusable && reusable.client_secret && reusable.amount === existing.totalCents
      && ['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(reusable.status)
      && (reusable.metadata?.shippingAddress ?? '') === shippingJson) {
      await takeFree();
      return {
        requiresPayment: true,
        ...freeField,
        basketOrderId: existing.basketOrderId,
        totalCents: existing.totalCents,
        shippingCents: linesShippingCents,
        taxCents: linesTaxCents, // #5116
        ...carriedTabField(carry, lines, cartLines),
        clientSecret: reusable.client_secret,
        paymentIntentId: reusable.id,
        publishableKey: env.STRIPE_PUBLISHABLE_KEY,
        ...paidHow,
      };
    }
  }
  // The sheet that holds the tab did not match this cart (or can no longer be paid): this order goes without the tab, which a closed sheet frees.
  let carriesTab = !!carry;
  if (carry && carry.tab.state === 'charging') {
    // #5814: under the price model the cart was priced with the tab in its payment; without the tab it is priced again as the cart alone
    // (what a card adds, and so the tax on it, differ). Nothing else about the lines changes: the same products, addresses and shipping.
    if (tabBankCents > 0) {
      cartLines = (await priceCartLines(env, cart, method)).lines;
      linesTaxCents = cartLines.reduce((sum, l) => sum + (l.taxCents || 0), 0);
    }
    lines = cartLines;
    carriesTab = false;
    assertAboveCardMinimum(lines.reduce((sum, line) => sum + line.chargeCents, 0));
  }
  // #5139: the order's total is what its payment charges: the lines' prices, their tax and, with the payment switch on, the card charge.
  const { basketOrderId, totalCents } = await createBasketOrder(env, { userId: user.user_id, buyerBuilderId: buyerBuilder.builder_id, lines, tabCollectedCents: carriesTab ? carry.collectedCents : 0 });
  if (carriesTab && !(await holdTabForOrder(env, { tabId: carry.tab.tab_id, basketOrderId, owedCents: carry.owedCents }))) {
    // Another payment took the tab between the read and now (a double tap on two sheets), or (#5814) a product went on the tab in that moment,
    // which this order does not carry: nothing was charged and the order is closed.
    await cancelPendingBasketOrder(env, basketOrderId);
    throw new HttpError('Your tab changed while this payment was starting. Try again in a moment. You were not charged.', 409, { code: ERROR_CODES.TAB_BUSY });
  }
  await takeFree();
  const orderCode = await orderCodeFor(basketOrderId);
  const paymentIntent = await stripeRequest(env, 'POST', 'payment_intents', {
    amount: totalCents,
    currency: 'usd',
    transfer_group: basketOrderId,
    // #5187: the order's code (one per cart: one charge), derived from the basket order's own id so a retry matches.
    statement_descriptor_suffix: orderCode,
    // #5140: a bank payment is an ACH Direct Debit, as for one product: the page collects the bank account with Stripe.js (the
    // details never pass through this Worker) and verification is Stripe's default. Its metadata says it is a bank payment and
    // whose, so it can be listed as on its way while it settles (worker/lib/bank-payments.js). A card payment sends none of this.
    ...(method === 'bank' ? {
      payment_method_types: { 0: 'us_bank_account' },
      payment_method_options: { us_bank_account: { verification_method: 'automatic' } },
    } : { payment_method_types: { 0: 'card' } }), // #5247: the page can only confirm a card, so Stripe offers nothing else
    metadata: { basketOrderId, shippingAddress: shippingJson, orderCode, ...(method === 'bank' ? { paymentMethod: 'bank', buyerUserId: user.user_id } : {}) },
  }, `basket:${basketOrderId}`).catch(async (err) => {
    // No payment exists: close the order so the tab it was holding is free at once, not after the day the sweep waits.
    if (carriesTab) { await cancelPendingBasketOrder(env, basketOrderId); await releaseTabOfClosedOrder(db, basketOrderId); }
    if (err instanceof HttpError && !err.code) {
      console.error('basket payment creation failed', err.message);
      throw new HttpError('Could not start the payment.', err.status, { code: ERROR_CODES.PAYMENT_NOT_STARTED });
    }
    throw err;
  });
  await attachBasketPaymentIntent(env, basketOrderId, paymentIntent.id);
  return {
    requiresPayment: true,
    ...freeField,
    basketOrderId,
    totalCents,
    shippingCents: linesShippingCents,
    taxCents: linesTaxCents, // #5116: the part of totalCents that is sales tax (0 while the switch is off), so the sheet can name it
    ...carriedTabField(carry, lines, cartLines),
    clientSecret: paymentIntent.client_secret,
    paymentIntentId: paymentIntent.id,
    publishableKey: env.STRIPE_PUBLISHABLE_KEY,
    ...paidHow,
  };
}

// POST /api/basket/checkout/cancel { basketOrderId } (#5135): the shopper closed the payment sheet of a cart payment that carries their tab. The payment is
// cancelled at Stripe and the order closed, so the tab is free at once instead of after the sweep. Only an order that holds a tab is touched here, so an
// ordinary cart payment is exactly as it was. A payment that already went through is finalized, never cancelled, and one still processing is left alone.
export async function handleBasketCheckoutCancel(request, env) {
  if (!basketCheckoutEnabled(env)) throw new HttpError('Not found', 404);
  const db = env.DB;
  const user = await requireVerifiedSession(request, db);
  await checkRateLimit(db, `basket-cancel:${user.user_id}`, BASKET_CHECKOUT_RATE_LIMIT_MAX);
  let input = {};
  try { input = await request.json(); } catch { input = {}; }
  const basketOrderId = typeof input?.basketOrderId === 'string' ? input.basketOrderId : '';
  const held = basketOrderId ? await db.prepare(`SELECT o.payment_intent_id FROM basket_orders o JOIN purchase_tabs t ON t.basket_order_id = o.basket_order_id
    WHERE o.basket_order_id = ? AND o.user_id = ? AND o.status = 'pending' AND t.state = 'charging' AND t.charge_mode = 'interactive'`).bind(basketOrderId, user.user_id).first() : null;
  if (!held) return json({ cancelled: false });
  if (held.payment_intent_id && stripeConfigured(env)) {
    let paymentIntent = await stripeRequest(env, 'GET', `payment_intents/${held.payment_intent_id}`);
    if (paymentIntent.status === 'succeeded') { await finalizeBasketPaymentIntent(env, paymentIntent); return json({ cancelled: false, paid: true }); }
    if (paymentIntent.status === 'processing') return json({ cancelled: false });
    // Only these statuses can be cancelled at Stripe; the card flow never leaves a payment in another one (e.g. requires_capture), and if it did the order would be closed without cancelling it.
    if (['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(paymentIntent.status)) {
      try {
        await stripeRequest(env, 'POST', `payment_intents/${held.payment_intent_id}/cancel`, {}, `basket-cancel:${basketOrderId}`);
      } catch (err) {
        // Refused: it may have just been paid. Read it again before closing anything.
        paymentIntent = await stripeRequest(env, 'GET', `payment_intents/${held.payment_intent_id}`);
        if (paymentIntent.status === 'succeeded') { await finalizeBasketPaymentIntent(env, paymentIntent); return json({ cancelled: false, paid: true }); }
        if (paymentIntent.status !== 'canceled') throw err;
      }
    }
  }
  await cancelPendingBasketOrder(env, basketOrderId);
  await releaseTabOfClosedOrder(db, basketOrderId);
  return json({ cancelled: true });
}

// #5135: the part of totalCents that is the shopper's tab, so the sheet can name it as its own line; nothing is added when no tab is carried.
// It is what the tab owes in all: its lines' prices and the sales tax they were sold with.
function carriedTabField(carry, lines, cartLines) {
  if (!carry || lines === cartLines) return {};
  return carry.owedCents > 0 ? { tabCents: carry.owedCents } : {};
}

// #5814: by the order as well as the payment. A payment that collects a tab is also the payment of the orders written at the sale, each
// of which is line 1 of its own order, so the payment and a line number no longer name one row.
async function lineRecorded(db, paymentIntentId, lineNo, basketOrderId) {
  return db.prepare('SELECT * FROM purchases WHERE payment_intent_id = ? AND basket_order_id = ? AND basket_line_no = ?').bind(paymentIntentId, basketOrderId, lineNo).first();
}

// Records one line as an ordinary purchase, once. Real money has already moved, so a vanished product or landlet takes
// the same orphan path as a one-product charge (#472): a row is always written.
async function recordBasketLine(env, order, line, paymentIntent, shippingAddressJson) {
  const db = env.DB;
  const existing = await lineRecorded(db, paymentIntent.id, line.line_no, order.basket_order_id);
  if (existing) return { row: existing, deliveryConfirmUrl: null };
  const amounts = {
    quantity: line.quantity,
    buyerLabel: line.buyer_label || null,
    unitPriceCents: line.unit_price_cents,
    totalCents: line.total_cents,
    commissionCents: line.commission_cents,
    builderShareCents: line.builder_share_cents,
    builderShareUnits: line.builder_share_units ?? null, // #5248: NULL on a line from before the exact share (whole cents, no fraction)
    // #5810: the line's exact seller and platform shares (NULL on a line priced before the price model). With them the seller's whole
    // cents are decided as the order row is written, from the seller's carry (worker/lib/seller-carry.js).
    sellerShareUnits: line.seller_share_units ?? null, platformShareUnits: line.platform_share_units ?? null,
    taxCents: line.tax_cents ?? 0, taxRateBps: line.tax_rate_bps ?? null, taxLocationCode: line.tax_location_code ?? null, // #5112
    platformShareCents: line.platform_share_cents,
    shippingCents: line.shipping_cents || 0, // #4812
    // #5139: how the order was paid, and this line's share of the card charge and of the bank discount (defaults on an older order).
    paymentMethod: order.payment_method === 'bank' ? 'bank' : 'card', cardChargeCents: line.card_charge_cents || 0, bankDiscountCents: line.bank_discount_cents || 0,
    // #5272: a line sold as a held sale writes its row in the held ledger with its order row (writePurchaseRow and the orphan path both
    // do), so one cannot exist without the other. The seller's part is the line's total less its commission, as its Transfer would be.
    ...(line.held && line.seller_id ? { heldSellerId: line.seller_id, heldShareCents: Math.max(0, line.total_cents - line.commission_cents) } : {}),
  };
  const basket = { basketOrderId: order.basket_order_id, lineNo: line.line_no };
  const isDigitalGood = !!line.is_digital_good;
  // Only a shipped product keeps the address (a digital good, an avatar or an animation has nothing to send).
  const addressForLine = isDigitalGood || line.is_avatar_category || line.is_animation_category ? null : shippingAddressJson;
  const instance = await db.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(line.instance_id).first();
  const template = await db.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(line.template_id).first();
  const builderId = instance && template ? await resolveFinalizeBuilderId(db, { builderId: line.landlet_owner_builder_id }) : null;
  let deliveryConfirmUrl = null;
  try {
    if (instance && template && builderId) {
      // The raw delivery-confirmation token exists only in this response (only its hash is stored), so it is read here
      // and handed to the buyer once, exactly as a one-product purchase does.
      const written = await writePurchaseRow(
        env, instance, template, { owner_builder_id: builderId }, amounts, paymentIntent.id, isDigitalGood, order.buyer_builder_id,
        !!line.is_avatar_category, `basket:${order.basket_order_id}:${line.line_no}`, !!line.is_animation_category, true,
        addressForLine, basket,
      );
      deliveryConfirmUrl = (await written.clone().json().catch(() => null))?.deliveryConfirmUrl ?? null;
    } else {
      await writeOrphanedPurchaseRow(env, {
        instanceId: line.instance_id, templateId: line.template_id, builderId: line.landlet_owner_builder_id || '',
        sellerId: line.seller_id || '', buyerBuilderId: order.buyer_builder_id || '', isAvatarCategory: String(!!line.is_avatar_category),
        isAnimationCategory: String(!!line.is_animation_category), shippingAddress: addressForLine || '',
      }, amounts, paymentIntent.id, isDigitalGood, basket);
    }
  } catch (error) {
    // A concurrent finalize recorded this line first: its row is the answer.
    const winner = await lineRecorded(db, paymentIntent.id, line.line_no, order.basket_order_id);
    if (!winner) throw error;
  }
  return { row: await lineRecorded(db, paymentIntent.id, line.line_no, order.basket_order_id), deliveryConfirmUrl };
}

// One Transfer per seller, out of this charge, for the sellers' share (price minus the commission) of their lines that
// still stand. Idempotent in Stripe by key, and only the rows still without a transfer id are written, so a rerun is
// harmless. A line already refunded is left out (its refund took the buyer's money back before the seller was paid).
// A seller who was suspended or closed between the payment and now is not paid: their lines are refunded whole to the
// buyer instead (#4616), so nobody pays a seller the platform has stopped.
// #5272: a line sold as a held sale (a row in the held ledger, in any state) is never paid from here. Its seller had no complete payout
// account when it was sold, and it is paid once, by the late Transfer (held-sales-transfer.js), when their set-up is complete. Without
// this a held line would be paid twice: its seller gets a Stripe account the moment they start set-up, which is all this step asks for.
export async function transferSellerShares(env, order, paymentIntent) {
  const db = env.DB;
  const { results: standing } = await db.prepare(`
    SELECT * FROM purchases
    WHERE basket_order_id = ? AND seller_id IS NOT NULL AND stripe_transfer_id IS NULL AND refunded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM held_seller_shares h WHERE h.purchase_id = purchases.purchase_id)
  `).bind(order.basket_order_id).all();
  const bySeller = new Map();
  for (const row of standing) {
    if (!bySeller.has(row.seller_id)) bySeller.set(row.seller_id, []);
    bySeller.get(row.seller_id).push(row);
  }
  // #4703: a failure for one seller (an account Stripe will not pay) must not stop the others being paid, nor leave a
  // charged basket looking unpaid. Every seller is tried, the first error is kept, and the caller finishes the order and
  // then rethrows it, so the webhook is redelivered and only the sellers still without a transfer are retried.
  let firstError = null;
  for (const [sellerId, rows] of bySeller) {
    try {
    const seller = await db.prepare('SELECT stripe_account_id, user_id FROM sellers WHERE seller_id = ?').bind(sellerId).first();
    const closed = await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(sellerId).first();
    if (closed || !seller || await isUserSuspended(db, seller.user_id)) {
      for (const row of rows) await refundLineWhole(env, row);
      continue;
    }
    if (!seller.stripe_account_id) {
      console.error('basket: seller has no payout account, share stays on the platform', order.basket_order_id, sellerId);
      continue;
    }
    const amountCents = rows.reduce((sum, r) => sum + r.total_cents - r.commission_cents, 0);
    if (amountCents <= 0) continue;
    const transfer = await stripeRequest(env, 'POST', 'transfers', {
      amount: amountCents,
      currency: 'usd',
      destination: seller.stripe_account_id,
      transfer_group: order.basket_order_id,
      ...(typeof paymentIntent.latest_charge === 'string' ? { source_transaction: paymentIntent.latest_charge } : {}),
      metadata: { basketOrderId: order.basket_order_id, sellerId },
    }, `basket-transfer:${order.basket_order_id}:${sellerId}:${rows.map((r) => r.basket_line_no).join('-')}`);
    await db.prepare(
      // #5272 (second read of #5653): never a held line. If one cart ever holds a held line and an ordinary line of the same seller
      // (their set-up completing between two lines being priced), this Transfer is the ordinary line's alone, and stamping its id on
      // the held line would send that line's later refund to the wrong Transfer.
      `UPDATE purchases SET stripe_transfer_id = ? WHERE basket_order_id = ? AND seller_id = ? AND stripe_transfer_id IS NULL AND refunded_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM held_seller_shares h WHERE h.purchase_id = purchases.purchase_id)`,
    ).bind(transfer.id, order.basket_order_id, sellerId).run();
    } catch (error) {
      console.error('basket: paying a seller failed, the others are still paid', order.basket_order_id, sellerId, error);
      firstError ??= error;
    }
  }
  return firstError;
}

// The whole price back to the buyer for a line whose seller can no longer be paid: a Stripe refund of the full total
// (no transfer exists to pull back, and the platform keeps no commission on a sale it did not complete), the line marked
// refunded, and the builder's commission taken back the usual way. The guard is atomic; Stripe's own key makes a retry safe.
// #5139: "whole" is everything the buyer paid for the line, so a card payment's share of the card companies' charge goes back
// with it (the platform bears Stripe's fee on a sale it stopped). `refunded_amount_cents` stays in terms of `total_cents`.
async function refundLineWhole(env, row) {
  const db = env.DB;
  const fromEarnings = await paidFromEarnings(db, row); // #5924 leaf 3: no card or bank to refund to; the whole amount goes back into the buyer's seller balance
  const guard = await db.prepare(
    `UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), refunded_amount_cents = ?
     WHERE purchase_id = ? AND refunded_at IS NULL AND paid_out_at IS NULL`,
  ).bind(row.total_cents, row.purchase_id).run();
  if (guard.meta.changes === 0) return;
  try {
    if (fromEarnings) {
      await sendEarningsRefundOnce(env, row, row.total_cents + (row.tax_cents || 0));
    } else {
      await stripeRequest(env, 'POST', 'refunds', {
        payment_intent: row.payment_intent_id,
        amount: row.total_cents + (row.card_charge_cents || 0) + (row.tax_cents || 0), // #5115: the tax goes back with it, and the card charge (#5139)
      }, `refund-seller-stopped:${row.purchase_id}`);
    }
  } catch (err) {
    await db.prepare('UPDATE purchases SET refunded_at = NULL, refunded_amount_cents = 0 WHERE purchase_id = ?').bind(row.purchase_id).run();
    throw err;
  }
  await clawBackPurchaseCommission(db, row, row.product_name || 'A product', {
    buyerRefundCents: row.total_cents + (row.tax_cents || 0),
    ...(fromEarnings ? { buyerMessage: earningsRefundMessage(row.total_cents + (row.tax_cents || 0)) } : {}), // #5924 leaf 3
  });
}

// One email to the buyer: a part per seller, then the total. Names and sellers are the orders' own records.
async function sendBasketReceipt(env, order, purchases) {
  const buyer = await env.DB.prepare('SELECT email FROM users WHERE user_id = ?').bind(order.user_id).first();
  if (!buyer?.email || purchases.length === 0) return;
  const bySeller = new Map();
  for (const p of purchases) {
    const seller = p.seller_name || 'the seller';
    if (!bySeller.has(seller)) bySeller.set(seller, []);
    // #5139: the receipt shows what was paid for each line (its price plus a card payment's share of the card charge: the price
    // in the world for a card) and their sum, which is what the payment charged.
    bySeller.get(seller).push({ name: p.product_name || 'a product', quantity: p.quantity, totalCents: p.total_cents + (p.card_charge_cents || 0) });
  }
  const sections = [...bySeller].map(([sellerName, lines]) => ({ sellerName, lines }));
  await sendEmail(env, { to: buyer.email, ...basketReceiptMessage(sections, order.total_cents, purchases.find((p) => p.order_code)?.order_code, purchases.reduce((sum, p) => sum + (p.tax_cents || 0), 0),
    // #5813: `priceModel` is whether this order was priced by the bank-price model (its lines then record the seller's exact share).
    // #5924: an order paid from the buyer's own seller earnings is said as that, not as the bank payment it is priced as.
    { method: order.earnings_account_id ? 'earnings' : (order.payment_method || 'card'), bankDiscountCents: order.bank_discount_cents || 0, priceModel: purchases.some((p) => p.seller_share_units != null) }) }); // #5116: the tax, itemised
}

// #5810 (leaf 4 of #5795, slice c): the fee Stripe really took on an order's one payment, stored on the order
// (`basket_orders.stripe_fee_cents`, migration 0308) when the payment is finished. The price model works the card companies'
// charge out in advance (2.9% and 30 cents, or the bank's 0.8%), and the real fee can differ: a card from abroad costs more, and
// the fee is charged on any sales tax too. Both come out of higglehaven's own 1%, so the admin view (leaf 9, #5815) shows the
// modelled charge beside this figure. It is read from the charge's balance transaction, once: an order that already has it is not
// asked about again, so the buyer's call and the webhook finishing the same payment cost one read between them.
// Only for an order priced by the model (a line carrying an exact seller share), so nothing is read while the switch is off.
// A fee Stripe has not worked out yet, or a read that fails, leaves the column NULL ("not known"); the next finish tries again.
export async function storeStripeFee(env, order, lines, paymentIntent) {
  if (order.stripe_fee_cents != null || !lines.some((line) => line.seller_share_units != null)) return false;
  const charge = paymentIntent?.latest_charge;
  const chargeId = typeof charge === 'string' ? charge : charge?.id;
  if (!chargeId) return false;
  const read = await stripeRequest(env, 'GET', `charges/${encodeURIComponent(chargeId)}?expand%5B%5D=balance_transaction`);
  const feeCents = read?.balance_transaction?.fee;
  if (!Number.isInteger(feeCents) || feeCents < 0) return false;
  const stored = await env.DB.prepare('UPDATE basket_orders SET stripe_fee_cents = ? WHERE basket_order_id = ? AND stripe_fee_cents IS NULL')
    .bind(feeCents, order.basket_order_id).run();
  return (stored.meta?.changes ?? 0) > 0;
}

// `answeringBuyer`: this is the buyer's own finalize call, not the webhook or a sweep (see the end of the function).
export async function finalizeBasketPaymentIntent(env, paymentIntent, { answeringBuyer = false } = {}) {
  const db = env.DB;
  const found = await getBasketOrder(env, paymentIntent.metadata?.basketOrderId);
  if (!found) {
    console.error('basket: payment succeeded for an unknown basket order', paymentIntent.id, paymentIntent.metadata?.basketOrderId);
    throw new HttpError('This payment does not match an order.', 400);
  }
  const { order, lines } = found;
  // #5135: a tab's payment that was given up (the card refused, or it needed the shopper) is cancelled at Stripe and its order with it; a late success on it is
  // refused here, because its tab is owed again and the same lines would otherwise be paid for twice.
  if (order.status === 'cancelled' && paymentIntent.metadata?.tabId) {
    // Money came in for a payment that was given up: the owner must be able to see it (the admin action log; no admin user, the system did it).
    // One row per payment: Stripe redelivers a webhook the Worker answers 409 for days, and each retry would otherwise add a row.
    await db.prepare(`INSERT INTO admin_action_log (log_id, admin_user_id, action_type, target_type, target_id, detail_json)
      SELECT ?, NULL, 'tab_payment_late_success', 'payment_intent', ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM admin_action_log WHERE action_type = 'tab_payment_late_success' AND target_id = ?)`)
      .bind(`admin-action-${crypto.randomUUID()}`, paymentIntent.id, JSON.stringify({ basketOrderId: order.basket_order_id, tabId: paymentIntent.metadata.tabId, amountCents: paymentIntent.amount ?? null }), paymentIntent.id)
      .run().catch((e) => console.error('tab: late success not logged', paymentIntent.id, e));
    throw new HttpError('This payment was cancelled.', 409);
  }
  if (order.payment_intent_id !== paymentIntent.id || (paymentIntent.amount != null && paymentIntent.amount !== order.total_cents)) {
    console.error('basket: payment does not match its order', paymentIntent.id, order.basket_order_id);
    throw new HttpError('This payment does not match its order.', 400);
  }
  const shippingAddressJson = paymentIntent.metadata?.shippingAddress || null;
  const deliveryConfirmUrls = [];
  for (const line of lines) {
    const { row, deliveryConfirmUrl } = await recordBasketLine(env, order, line, paymentIntent, shippingAddressJson);
    if (deliveryConfirmUrl && row) deliveryConfirmUrls.push({ purchaseId: row.purchase_id, productName: line.product_name, url: deliveryConfirmUrl });
  }
  await stampOrderCode(db, paymentIntent).catch((e) => console.error('order code not stored', paymentIntent.id, e)); // #5187
  const transferError = await transferSellerShares(env, order, paymentIntent);
  const firstFinalize = await markBasketOrderPaid(env, order.basket_order_id);
  // #5810: what Stripe really took on this payment, for the admin figures. Never a reason to fail a payment that has gone through.
  await storeStripeFee(env, order, lines, paymentIntent).catch((error) => console.error('basket: the fee Stripe took was not stored', order.basket_order_id, error?.message || error));
  // #5135: an order made for a tab settles the tab once its purchases exist (it checks that itself; a no-op for every other order).
  const tabOfOrder = await db.prepare('SELECT tab_id FROM purchase_tabs WHERE basket_order_id = ?').bind(order.basket_order_id).first();
  if (tabOfOrder) await completeTabSettlement(env, { tabId: tabOfOrder.tab_id, paymentIntentId: paymentIntent.id });
  // What was bought leaves the basket; anything added since stays.
  // #5140: a bank payment's products left the cart when it was recorded as on its way, days ago for all we know, so one of
  // them that is in the cart now was put there again by the shopper and is theirs to keep. Only a payment never recorded
  // as on its way (or recorded only as failed, which puts its products back) still has them to take out here.
  const waiting = order.payment_method === 'bank'
    ? await db.prepare('SELECT status FROM bank_payments WHERE payment_intent_id = ?').bind(paymentIntent.id).first()
    : null;
  if (!waiting || waiting.status === 'failed') {
    await db.prepare(`
      DELETE FROM basket_lines WHERE user_id = ? AND instance_id IN (SELECT instance_id FROM basket_order_lines WHERE basket_order_id = ?)
    `).bind(order.user_id, order.basket_order_id).run();
  }
  const { results } = await db.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(order.basket_order_id).all();
  // #4617: one receipt, once (only the call that made the basket paid sends it), never a reason to fail a payment.
  if (firstFinalize) {
    try { await sendBasketReceipt(env, order, results); } catch (error) { console.error('basket: receipt email failed', order.basket_order_id, error); }
  }
  // #4703: the order is finished whatever happened to one seller's Transfer, and the failure is then reported so Stripe
  // redelivers the webhook (every step above is idempotent, and only a seller still without a transfer is tried again).
  // #5140: but not to the buyer. Their money has moved and their order is recorded; a seller's Transfer that could not be made
  // is ours to make later (the webhook's own call fails and is redelivered, and retryMissingBasketTransfers tries every
  // paid line still without one on the cron), never theirs to retry, and the reason is the provider's sentence about the
  // platform's own account ("insufficient available funds in your Stripe account"), which a buyer must never read. Stripe's
  // test mode showed both: a cart paid by bank is transferred out of the platform's available balance, so it can be refused
  // while the order is perfectly good. It was already logged above, with the order and the seller.
  if (transferError && !answeringBuyer) throw transferError;
  // deliveryConfirmUrls: one per physical line recorded by THIS call (a line recorded earlier by the webhook has its link
  // lost, as for a one-product purchase; the buyer confirms from My purchases).
  // #5810: an order of one product priced by the price model also answers `purchase` (and its delivery link), the shape Buy's own
  // finalize answers, so a product bought alone and finished as a cart of one reads the same to the page. Only such an order: with the
  // model's switch off no row carries an exact seller share, and a cart's answer is exactly what it was.
  const one = results.length === 1 && lines.length === 1 && results[0].seller_share_units != null
    ? { purchase: purchaseFromRow(results[0]), ...(deliveryConfirmUrls[0] ? { deliveryConfirmUrl: deliveryConfirmUrls[0].url } : {}) }
    : {};
  return json({ basketOrderId: order.basket_order_id, purchases: results.map(purchaseFromRow), deliveryConfirmUrls, ...one });
}
