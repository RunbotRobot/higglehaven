// #5256: a cart that holds an avatar beside an ordinary product, paid by card and then the avatar's line refunded, against Stripe's
// TEST mode. The cart has taken an avatar or an animation (one of each) since #5442, and paying such a cart was left as it was
// (worker/lib/basket-checkout.js untouched); what Stripe then holds for it was only ever checked against a mock. This file makes
// the cart and the refund through the app's real routes and asks Stripe what it holds:
//   1. the cart keeps the avatar at one (a second add changes nothing, a quantity of two is refused) and says its line is bought once;
//   2. one charge on the platform for both lines, and one Transfer to the seller of both lines' prices less the commission;
//   3. the buyer owns the avatar afterwards, by that order, and My purchases lists both lines under one cart order;
//   4. the seller's refund of the avatar's line sends the buyer 99% of the avatar's price in one refund, takes the seller's share of
//      that line back out of the Transfer in one reversal, and leaves the other line alone;
//   5. the avatar is no longer owned, so it can go in a cart again; asked a second time, the refund is refused and nothing moves.
//
// No sales tax and no payment choice here: both switches are off on this file's server, as on the live site. This only ever runs
// with the test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate) and refuses any other key; the card is
// Stripe's own test payment method, and the seller is a Stripe Connect TEST account made with Stripe's documented test values.
//
// Skips (not fails) when E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY aren't set, like the other real-Stripe files.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, goToMode } from './helpers.mjs';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: cart-avatar-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. No payment here can touch a real card.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: cart-avatar-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER_LABEL = 'CartAvatarRealStripeSeller';
const BUYER_LABEL = 'CartAvatarRealStripeBuyer';
const AVATAR = { templateId: 'cart-avatar-real-stripe-avatar', instanceId: 'cart-avatar-real-stripe-avatar-instance', name: 'Cart Avatar Real Stripe Avatar', priceCents: 400 };
const CRATE = { templateId: 'cart-avatar-real-stripe-crate', instanceId: 'cart-avatar-real-stripe-crate-instance', name: 'Cart Avatar Real Stripe Crate', priceCents: 600 };
// Outside Washington, for the crate (the avatar ships nowhere).
const SHIPPING_ADDRESS = { name: 'E2E Buyer', line1: '1120 SW 5th Ave', city: 'Portland', region: 'OR', postalCode: '97204', country: 'US' };

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [pathAndQuery, options]);
}
const post = (page, pathAndQuery, body) => fetchJson(page, pathAndQuery, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// Stripe's own API, test mode, for the two things the app has no route for: confirming the payment with a test card (a
// person does this in the payment sheet) and reading what Stripe then holds. The key is never printed. `account` asks as
// one of the platform's own connected TEST accounts (the seller this file made), for its balance only.
async function stripe(method, pathAndQuery, params, account) {
  const res = await fetch(`https://api.stripe.com/v1/${pathAndQuery}`, {
    method,
    headers: { authorization: `Bearer ${SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded', ...(account ? { 'stripe-account': account } : {}) },
    body: params ? new URLSearchParams(params) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
// A Stripe balance in cents, money still pending included: a card payment's money is pending for days, and what matters
// here is what the account holds in all.
async function balanceOf(account) {
  const { body } = await stripe('GET', 'balance', undefined, account);
  const usd = (list) => (list || []).filter((b) => b.currency === 'usd').reduce((sum, b) => sum + b.amount, 0);
  return { available: usd(body?.available), pending: usd(body?.pending), total: usd(body?.available) + usd(body?.pending) };
}

// This machine's own D1, the one this file's wrangler dev serves (never a remote database: --local). The server has the
// same file open, so a write can find it busy: tried a few times.
function localSql(statement) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'higglehaven-db', '--local', '--json', '--command', statement], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return JSON.parse(out.slice(out.indexOf('[')))[0]?.results ?? [];
    } catch (err) {
      if (attempt >= 4) throw err;
      execFileSync('sleep', ['3']);
    }
  }
}

// The same real sign-up and real card step as e2e/purchase-checkout-real-stripe.test.mjs (see its comments: with real Stripe
// configured the adult step is a real Stripe card Element, and one test card verifies one account only).
async function signUpAndVerifyWithRealCard(page, label, cardNumber) {
  if ((await page.locator('#auth-modal.visible').count()) === 0) {
    await goToMode(page, 'shop');
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  }
  await page.waitForSelector('#auth-modal.visible', { timeout: 15000 });
  await page.click('.auth-tab-btn[data-auth-view="signup"]');
  await page.fill('#auth-signup-username', label);
  await page.fill('#auth-signup-email', emailForLabel(label));
  await page.fill('#auth-signup-password', 'e2e-test-password-123');
  await page.check('#auth-signup-age-attest');
  const [signupResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/auth/signup'), { timeout: 300000 }),
    page.click('#auth-signup-form button[type="submit"]'),
  ]);
  if (!signupResponse.ok()) throw new Error(`signup failed with HTTP ${signupResponse.status()}`);
  await page.waitForSelector('#auth-modal:not(.visible)', { state: 'attached', timeout: 10000 });
  await page.waitForSelector('#verify-modal.visible', { timeout: 15000 });
  await page.waitForSelector('#verify-card-step:not([hidden])', { timeout: 30000 });
  await page.waitForFunction(() => !document.getElementById('verify-continue-btn').disabled, null, { timeout: 30000 });
  const stripeFrame = page.frameLocator('iframe[name^="__privateStripeFrame"]').first();
  await stripeFrame.locator('[name="cardnumber"]').fill(cardNumber);
  await stripeFrame.locator('[name="exp-date"]').fill('12/34');
  await stripeFrame.locator('[name="cvc"]').fill('123');
  await stripeFrame.locator('[name="postal"]').fill('42424');
  await page.click('#verify-continue-btn');
  await page.waitForSelector('#verify-modal:not(.visible)', { state: 'attached', timeout: 60000 });
}

// --- The seller: a verified account, a lándlet, an avatar and a crate placed on it, and a real Stripe Connect TEST account made
// through the app's own onboarding route with Stripe's documented instant-verification values (not a real person's). The
// seller's page stays open: the refund below is the seller's own, asked from it. ---
const { browser: sellerBrowser, page: sellerPage, errors: sellerErrors } = await launchPage({ promptAnswer: SELLER_LABEL });
await signUpAndVerifyWithRealCard(sellerPage, SELLER_LABEL, '4242424242424242');

await fetchJson(sellerPage, '/api/builders/me');
const { seller } = (await fetchJson(sellerPage, '/api/sellers/me')).body;
const greenbelt = (await fetchJson(sellerPage, '/api/landlets?status=greenbelt&limit=20')).body.landlets;
let landlet = null;
for (const candidate of greenbelt) {
  const claimed = await post(sellerPage, `/api/landlets/${candidate.landletId}/claim`, {});
  if (claimed.status === 200) { landlet = claimed.body.landlet || candidate; break; }
  console.log('could not claim', candidate.landletId, claimed.status, JSON.stringify(claimed.body));
}
if (!landlet) throw new Error('no lándlet could be claimed for the seller');

let productsMade = true;
for (const [n, product] of [AVATAR, CRATE].entries()) {
  const made = await post(sellerPage, '/api/catalog', {
    templateId: product.templateId, name: product.name, ...(product === AVATAR ? { category: 'avatar' } : {}), color: '#557755',
    dimensions: { width: 1, depth: 1, height: 1 }, priceCents: product.priceCents, sellerId: seller.sellerId,
  });
  const placed = await post(sellerPage, '/api/instances', { instanceId: product.instanceId, landletId: landlet.landletId, templateId: product.templateId, x: n * 2, y: 0 });
  console.log(`${product.name} made and placed (should be 201 201):`, made.status, placed.status, made.status === 201 && placed.status === 201 ? '' : JSON.stringify([made.body, placed.body]));
  productsMade = productsMade && made.status === 201 && placed.status === 201;
}

const stripeAccountInput = {
  individual: {
    firstName: 'Test', lastName: 'Seller', dobDay: 1, dobMonth: 1, dobYear: 1902, ssnLast4: '0000', idNumber: '000000000', phone: '+14155550100',
    addressLine1: 'address_full_match', addressCity: 'San Francisco', addressState: 'CA', addressPostalCode: '94105', addressCountry: 'US',
  },
  externalAccount: { currency: 'usd', routingNumber: '110000000', accountNumber: '000123456789' },
};
let stripeAccountResult = await post(sellerPage, '/api/sellers/me/stripe-account', stripeAccountInput);
// Waiting for Stripe's test mode to finish checking the new account. Two ways of asking, because each alone has failed on CI:
// re-sending the form (what a seller's "resubmit" does) is refused once Stripe has verified the identity ("ID numbers cannot be
// changed after identity is verified"), and reading the status (`?refresh=1`, the app's own re-read from Stripe) stayed
// "pending" for a minute in nine runs of twelve on 2026-12-23 while re-sending was still reaching "complete" on main. So each
// round reads, then re-sends unless Stripe has already refused a re-send, and the log says which of the two saw it complete.
let resendRefused = false;
let completeSeenBy = stripeAccountResult.body?.status === 'complete' ? 'the first answer' : null;
for (let attempt = 0; attempt < 19 && stripeAccountResult.body?.status !== 'complete'; attempt++) {
  await sellerPage.waitForTimeout(resendRefused ? 6000 : 3000); // once only reading, Stripe has taken about a minute: wait longer between the reads the limit allows
  const read = await fetchJson(sellerPage, '/api/sellers/me/stripe-account?refresh=1');
  let line = `read ${read.status} ${read.body?.status ?? read.body?.error ?? ''}`;
  if (read.status === 200 && read.body?.status === 'complete') { stripeAccountResult = read; completeSeenBy = `the read, round ${attempt + 1}`; console.log(`seller's Stripe account, round ${attempt + 1}: ${line} (complete, seen by the read)`); break; }
  if (!resendRefused) {
    const resent = await fetchJson(sellerPage, '/api/sellers/me/stripe-account', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(stripeAccountInput) });
    line += `; re-sent ${resent.status} ${resent.body?.status ?? resent.body?.error ?? ''}`;
    if (resent.status === 200) stripeAccountResult = resent;
    else if (resent.status === 400) resendRefused = true; // from here on the account is only read
    if (resent.status === 200 && resent.body?.status === 'complete') { line += ' (complete, seen by the re-send)'; completeSeenBy = `the re-send, round ${attempt + 1}`; }
  }
  console.log(`seller's Stripe account, round ${attempt + 1}: ${line}`, JSON.stringify(stripeAccountResult.body?.requirementsCurrentlyDue ?? []));
}
console.log(`NOTE: the seller's test account was ${completeSeenBy ? `complete, seen by ${completeSeenBy}` : 'never complete'}${resendRefused ? '; Stripe refused a re-send of the form' : ''}`);
const sellerAccountComplete = stripeAccountResult.body?.status === 'complete';
console.log('seller\'s Stripe test account is complete (should be true):', sellerAccountComplete);

const [sellerRow] = localSql(`SELECT s.stripe_account_id AS id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${emailForLabel(SELLER_LABEL)}'`);
const sellerAccountId = sellerRow?.id ?? null;

// --- The buyer: a verified account. The cart is asked of the app's real routes from this signed-in page. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');
const buyerBuilderId = (await fetchJson(page, '/api/builders/me')).body?.builder?.builderId ?? null;

// 1. The cart: the avatar and the crate. The avatar stays at one.
const addedAvatar = await post(page, '/api/basket', { instanceId: AVATAR.instanceId });
const addedCrate = await post(page, '/api/basket', { instanceId: CRATE.instanceId });
const addedAgain = await post(page, '/api/basket', { instanceId: AVATAR.instanceId });
const two = await fetchJson(page, `/api/basket/${AVATAR.instanceId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quantity: 2 }) });
const listed = (await fetchJson(page, '/api/basket')).body?.lines || [];
const onceOnlyOf = Object.fromEntries(listed.map((line) => [line.instanceId, line.onceOnly]));
console.log('cart: avatar, crate, avatar again (should be 201 201 201, quantity 1):', addedAvatar.status, addedCrate.status, addedAgain.status, addedAgain.body?.line?.quantity,
  '| a quantity of two for the avatar (should be 400):', two.status, '| bought-once marks:', JSON.stringify(onceOnlyOf));
const cartKeepsOne = addedAvatar.status === 201 && addedCrate.status === 201 && addedAgain.status === 201 && addedAgain.body?.line?.quantity === 1
  && two.status === 400 && listed.length === 2 && onceOnlyOf[AVATAR.instanceId] === true && onceOnlyOf[CRATE.instanceId] === false;

// 2. Paying it: one charge on the platform, one Transfer to the seller.
const TOTAL_CENTS = AVATAR.priceCents + CRATE.priceCents;
const sellerBefore = sellerAccountId ? await balanceOf(sellerAccountId) : { total: 0 };
const cart = await post(page, '/api/basket/checkout', { expected: { [AVATAR.instanceId]: AVATAR.priceCents, [CRATE.instanceId]: CRATE.priceCents }, shippingAddress: SHIPPING_ADDRESS });
console.log('checkout (should be 200, the two prices and no tax):', cart.status, JSON.stringify({ totalCents: cart.body?.totalCents, taxCents: cart.body?.taxCents, error: cart.body?.error, code: cart.body?.code }));
const intentId = typeof cart.body?.paymentIntentId === 'string' ? cart.body.paymentIntentId : null;
if (cart.status !== 200 || !intentId) {
  console.log('FAIL: Stripe test mode: the cart with an avatar could not be checked out, so nothing after it can be checked');
  await browser.close();
  await sellerBrowser.close();
  process.exit(1);
}
const confirmed = await stripe('POST', `payment_intents/${intentId}/confirm`, { payment_method: 'pm_card_visa', return_url: 'https://example.com/' });
let finalized = await post(page, '/api/purchases/finalize', { paymentIntentId: intentId });
const transfersNow = async () => (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(cart.body.basketOrderId)}&limit=10`)).body?.data || [];
let transfers = await transfersNow();
// The seller's Transfer is made by the app when the order is finalized; asking again is what the cron does if Stripe was not ready.
for (let attempt = 0; attempt < 6 && transfers.length === 0; attempt++) {
  await new Promise((r) => setTimeout(r, 5000));
  finalized = await post(page, '/api/purchases/finalize', { paymentIntentId: intentId });
  transfers = await transfersNow();
}
const purchases = finalized.body?.purchases || [];
const avatarPurchase = purchases.find((p) => p.instanceId === AVATAR.instanceId) || null;
const cratePurchase = purchases.find((p) => p.instanceId === CRATE.instanceId) || null;
const sellerShareOf = (p) => p.totalCents - p.commissionCents;
const bothShares = avatarPurchase && cratePurchase ? sellerShareOf(avatarPurchase) + sellerShareOf(cratePurchase) : null;
const intentPaid = (await stripe('GET', `payment_intents/${intentId}`)).body || {};
const sellerPaid = sellerAccountId ? await balanceOf(sellerAccountId) : { total: 0 };
console.log('confirmed and finalized (should be succeeded, two purchases, one transfer of both lines less the commission):', confirmed.body?.status, finalized.status,
  JSON.stringify(purchases.map((p) => ({ instanceId: p.instanceId, totalCents: p.totalCents, commissionCents: p.commissionCents }))),
  JSON.stringify(transfers.map((t) => ({ amount: t.amount, toTheSeller: t.destination === sellerAccountId }))), `| should be one transfer of ${bothShares}`,
  '| the seller\'s balance:', JSON.stringify(sellerBefore), JSON.stringify(sellerPaid));
const paidRight = cart.body.totalCents === TOTAL_CENTS && (cart.body.taxCents ?? 0) === 0
  && confirmed.body?.status === 'succeeded' && [200, 201].includes(finalized.status) && purchases.length === 2
  && avatarPurchase?.totalCents === AVATAR.priceCents && cratePurchase?.totalCents === CRATE.priceCents
  // One charge on the platform for both lines, with no destination and no fee; one Transfer of the seller's share of both.
  && intentPaid.amount === TOTAL_CENTS && !intentPaid.transfer_data && !intentPaid.application_fee_amount
  && transfers.length === 1 && transfers[0].destination === sellerAccountId && transfers[0].amount === bothShares
  && sellerPaid.total - sellerBefore.total === bothShares;

// 3. The avatar is the buyer's, by that order; My purchases lists both lines under the one cart order.
const ownedRows = () => localSql(`SELECT o.template_id, p.purchase_id FROM owned_avatars o LEFT JOIN owned_avatar_purchases p ON p.builder_id = o.builder_id AND p.template_id = o.template_id WHERE o.builder_id = '${buyerBuilderId}' AND o.template_id = '${AVATAR.templateId}'`);
const owned = ownedRows();
const mine = (await fetchJson(page, '/api/purchases/mine')).body?.purchases || [];
const cartOrders = [...new Set(mine.map((p) => p.basketOrderId))];
console.log('owned after paying (should be one row, by the avatar\'s purchase):', JSON.stringify(owned), avatarPurchase?.purchaseId, '| My purchases:', JSON.stringify(mine.map((p) => ({ productName: p.productName, totalCents: p.totalCents, refunded: Boolean(p.refundedAt) }))), '| cart orders:', cartOrders.length);
const ownedRight = owned.length === 1 && owned[0].purchase_id === avatarPurchase?.purchaseId
  && mine.length === 2 && cartOrders.length === 1 && cartOrders[0] === cart.body.basketOrderId
  && mine.some((p) => p.productName === AVATAR.name) && mine.some((p) => p.productName === CRATE.name);
// Owned now, so it is refused a place in a cart, as Buy refuses it.
const whileOwned = await post(page, '/api/basket', { instanceId: AVATAR.instanceId });
console.log('the avatar added to a cart while owned (should be 409 already_owned):', whileOwned.status, whileOwned.body?.code);

// 4. The seller refunds the avatar's line.
const refundCents = Math.round(AVATAR.priceCents * 0.99);
const avatarShare = avatarPurchase ? sellerShareOf(avatarPurchase) : null;
const refunded = avatarPurchase ? await post(sellerPage, `/api/purchases/${avatarPurchase.purchaseId}/refund`, {}) : { status: 0, body: null };
const after = (await stripe('GET', `payment_intents/${intentId}?expand[]=latest_charge`)).body || {};
const charge = after.latest_charge || {};
const refunds = (await stripe('GET', `refunds?payment_intent=${intentId}&limit=10`)).body?.data || [];
const transfer = transfers[0] ? (await stripe('GET', `transfers/${transfers[0].id}`)).body || {} : {};
const reversals = transfers[0] ? (await stripe('GET', `transfers/${transfers[0].id}/reversals?limit=10`)).body?.data || [] : [];
const sellerAfter = sellerAccountId ? await balanceOf(sellerAccountId) : { total: 0 };
console.log('the avatar line\'s refund (should be 200):', refunded.status, refunded.body?.error || '', '| at Stripe:', JSON.stringify({
  charge: { amount: charge.amount, refunded: charge.amount_refunded }, refunds: refunds.map((r) => ({ amount: r.amount, status: r.status })),
  transfer: { amount: transfer.amount, reversed: transfer.amount_reversed }, reversals: reversals.map((r) => ({ amount: r.amount })),
}), `| should be: refunded ${refundCents}, reversed ${avatarShare}`, '| the seller\'s balance after:', JSON.stringify(sellerAfter));
const refundRight = refunded.status === 200 && Boolean(refunded.body?.purchase?.refundedAt)
  // The buyer: one refund, of 99% of the avatar's price; the crate's money is untouched.
  && charge.amount === TOTAL_CENTS && charge.amount_refunded === refundCents && refunds.length === 1 && refunds[0].amount === refundCents
  // The seller: the avatar line's whole share comes back in one reversal, and the crate's share stays.
  && transfer.amount_reversed === avatarShare && reversals.length === 1 && reversals[0].amount === avatarShare
  && sellerAfter.total - sellerBefore.total === (cratePurchase ? sellerShareOf(cratePurchase) : NaN);

// 5. The avatar is no longer the buyer's, My purchases says which line was refunded, and it can go in a cart again.
const ownedAfter = ownedRows();
const mineAfter = (await fetchJson(page, '/api/purchases/mine')).body?.purchases || [];
const refundedNames = mineAfter.filter((p) => p.refundedAt).map((p) => p.productName);
const addable = await post(page, '/api/basket', { instanceId: AVATAR.instanceId });
if (addable.status === 201) await fetchJson(page, `/api/basket/${AVATAR.instanceId}`, { method: 'DELETE' });
console.log('owned after the refund (should be none):', JSON.stringify(ownedAfter), '| refunded in My purchases (should be the avatar only):', JSON.stringify(refundedNames), '| the avatar added to a cart again (should be 201):', addable.status, addable.body?.code || '');
const withdrawnRight = whileOwned.status === 409 && whileOwned.body?.code === 'already_owned'
  && ownedAfter.length === 0 && refundedNames.length === 1 && refundedNames[0] === AVATAR.name && addable.status === 201;

// Asked again, the refund is refused and nothing more moves at Stripe.
const again = avatarPurchase ? await post(sellerPage, `/api/purchases/${avatarPurchase.purchaseId}/refund`, {}) : { status: 0 };
const chargeAgain = (await stripe('GET', `payment_intents/${intentId}?expand[]=latest_charge`)).body?.latest_charge || {};
const transferAgain = transfers[0] ? (await stripe('GET', `transfers/${transfers[0].id}`)).body || {} : {};
console.log('the refund asked a second time (should be 409, and Stripe unchanged):', again.status, JSON.stringify({ refunded: chargeAgain.amount_refunded, reversed: transferAgain.amount_reversed }));
const refusedSecondTime = again.status === 409 && chargeAgain.amount_refunded === refundCents && transferAgain.amount_reversed === avatarShare;

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working.
// A re-send of the payout form that Stripe refused (see the wait for the seller's account) leaves the browser's own line for that 400 on the
// seller's page. It is the one expected there; any other error still counts.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
// This file's own refusals each leave one console line: the quantity of two (400) and the add while owned (409) on the buyer's
// page, the second refund (409) on the seller's. Those lines are this file's doing. Any other still counts.
const dropOne = (list, status) => { const at = list.findIndex((e) => new RegExp(`Failed to load resource: the server responded with a status of ${status}`).test(e)); if (at >= 0) list.splice(at, 1); };
if (two.status === 400) dropOne(errors, 400);
if (whileOwned.status === 409) dropOne(errors, 409);
if (again.status === 409) dropOne(sellerErrors, 409);
console.log('products made / seller complete / cart keeps one / paid right / owned right / refund right / withdrawn right / refused a second time:',
  productsMade, sellerAccountComplete, cartKeepsOne, paidRight, ownedRight, refundRight, withdrawnRight, refusedSecondTime);
const pass = productsMade && sellerAccountComplete && cartKeepsOne && paidRight && ownedRight && refundRight && withdrawnRight && refusedSecondTime
  && errors.length === 0 && sellerErrors.length === 0;
await browser.close();
await sellerBrowser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
const LABEL = 'Stripe test mode: a cart with an avatar and a crate is one charge and one transfer, the avatar is owned, and refunding its line takes back only that line and the avatar';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
