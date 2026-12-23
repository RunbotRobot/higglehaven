// #5317 (part of #1402): refunding a one-product order that carried Washington sales tax, against Stripe's TEST mode.
//
// A taxed order's charge is price + tax, and what the platform takes back out of the seller's transfer is commission + tax.
// When the seller refunds it, the app sends three calls of its own (worker/lib/purchase-lifecycle.js,
// refundTaxedSinglePurchase): the buyer's refund of R + t (R is 99% of the price, t is all of the tax), a reversal of R on
// the seller's transfer, and a refund of the commission's share of R on the platform's fee. Until now those were pinned only
// against a mock, which agrees with our reasoning and not with Stripe, and the first version of that code was wrong in a
// way a mock could not catch. This file makes the order and the refund through the app's real routes and then asks Stripe
// what it holds:
//   1. the charge was made for price + tax, with commission + tax as the platform's fee and the seller as its destination;
//   2. after the refund the buyer has R + t back, in one refund;
//   3. the seller's transfer is reversed by exactly R, and the platform's fee refunded by exactly the commission's share;
//   4. the seller's own Stripe balance is down by (price - commission) at 99% and holds none of the tax at any point;
//   5. the platform's own balance movements for this order add up to what it should keep: nothing but Stripe's own
//      processing fee on the charge is lost, and no tax stays anywhere.
//   6. the same for a line of a cart (added after the first pass of this file): one charge on the platform, a Transfer for the
//      seller, and a refund that takes the seller's whole share back and leaves the platform the 1% the buyer is not refunded.
//
// The payment sheet is not driven here (e2e/purchase-checkout-real-stripe.test.mjs does that): the payment is made through
// the app's real route from the buyer's signed-in page and confirmed at Stripe with its documented test card, which is the
// step the sheet performs for a person.
//
// It runs only with the test-mode keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate), and only on its own server with
// SALES_TAX_ENABLED on (SALES_TAX_TEST_FILES there): the live Worker's switch is not touched. Skips, not fails, when the
// keys are not set, like the other real-Stripe files. Self-contained, by this suite's convention.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, goToMode } from './helpers.mjs';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: taxed-refund-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. No payment here can touch a real card.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: taxed-refund-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER_LABEL = 'TaxedRefundRealStripeSeller';
const BUYER_LABEL = 'TaxedRefundRealStripeBuyer';
const PRICE_CENTS = 1999;
// A real street address in Washington (the Space Needle's), so the state's rate service can place it.
const SHIPPING_ADDRESS = { name: 'E2E Buyer', line1: '400 Broad St', city: 'Seattle', region: 'WA', postalCode: '98109', country: 'US' };
// The same key worker/lib/sales-tax-rate.js makes for that address (its addressKey): line 1, city and ZIP, lower-cased.
const ADDRESS_KEY = '400 broad st|seattle|98109';
// What is stored for it below, used only if the state's service does not answer during the run. Seattle's combined rate
// and location code when this was written; the figures the file checks are worked out from whatever rate the app used.
const STORED_RATE_BPS = 1035;
const STORED_LOCATION_CODE = 1726;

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

// --- The seller: a verified account, a lándlet, a priced product placed on it, and a real Stripe Connect TEST account made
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

const templateId = 'taxed-refund-real-stripe-product';
const made = await post(sellerPage, '/api/catalog', {
  templateId, name: 'Taxed Refund Real Stripe Product', color: '#557755', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: PRICE_CENTS, sellerId: seller.sellerId,
});
console.log('priced product made (should be 201):', made.status, made.status === 201 ? '' : JSON.stringify(made.body));
const instanceId = 'taxed-refund-real-stripe-instance';
const placed = await post(sellerPage, '/api/instances', { instanceId, landletId: landlet.landletId, templateId, x: 0, y: 0 });
console.log('product placed on the seller\'s lándlet (should be 201):', placed.status, placed.status === 201 ? '' : JSON.stringify(placed.body));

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

// --- The buyer: a verified account. The purchase is asked of the app's real routes from this signed-in page. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');
await fetchJson(page, '/api/builders/me'); // the buyer's builder profile, as the app makes it before a first purchase

// The rate. The app asks the state's own rate service first and falls back to an answer it has stored for the same address
// this quarter, so one is stored here: the run then does not depend on the state's service being reachable from CI.
const quarter = `${new Date().getUTCFullYear()}Q${Math.floor(new Date().getUTCMonth() / 3) + 1}`;
localSql(`INSERT INTO wa_sales_tax_rate_answers (address_key, quarter, zip5, location_code, rate_bps, result_code) VALUES ('${ADDRESS_KEY}', '${quarter}', '98109', ${STORED_LOCATION_CODE}, ${STORED_RATE_BPS}, 0) ON CONFLICT(address_key, quarter) DO NOTHING`);

// 1. The taxed purchase. The app answers what it will charge and how much of it is tax.
const first = await post(page, `/api/instances/${instanceId}/purchase`, { expectedUnitPriceCents: PRICE_CENTS, shippingAddress: SHIPPING_ADDRESS, idempotencyKey: 'taxed-refund-real-1' });
const taxCents = first.body?.taxCents;
console.log('taxed purchase made (should be 200, with tax):', first.status, JSON.stringify({ requiresPayment: first.body?.requiresPayment, chargeCents: first.body?.chargeCents, taxCents, error: first.body?.error, code: first.body?.code }));
const firstMade = first.status === 200 && first.body.requiresPayment === true && Number.isInteger(taxCents) && taxCents > 0
  && first.body.chargeCents === PRICE_CENTS + taxCents && typeof first.body.paymentIntentId === 'string';
if (!firstMade) {
  console.log('page errors:', [...errors, ...sellerErrors]);
  console.log('FAIL: Stripe test mode: a taxed purchase could not be made, so its refund cannot be checked');
  await browser.close();
  await sellerBrowser.close();
  process.exit(1);
}
const paymentIntentId = first.body.paymentIntentId;
const madeAtStripe = (await stripe('GET', `payment_intents/${paymentIntentId}`)).body;
const sellerAccountId = madeAtStripe.transfer_data?.destination;
const commissionCents = Number(madeAtStripe.metadata?.commissionCents);
const rateBps = Number(madeAtStripe.metadata?.taxRateBps);
console.log('the payment at Stripe:', JSON.stringify({ amount: madeAtStripe.amount, fee: madeAtStripe.application_fee_amount, destinationIsAnAccount: /^acct_/.test(sellerAccountId || ''), commissionCents, taxCents: madeAtStripe.metadata?.taxCents, taxRateBps: rateBps, taxLocationCode: madeAtStripe.metadata?.taxLocationCode }));
// Price + tax is charged; commission + tax is the platform's part of it; the tax is the rate on the price, to the cent.
const shapedRight = madeAtStripe.amount === PRICE_CENTS + taxCents
  && Number.isInteger(commissionCents) && commissionCents > 0 && commissionCents < PRICE_CENTS
  && madeAtStripe.application_fee_amount === commissionCents + taxCents
  && /^acct_/.test(sellerAccountId || '') && !madeAtStripe.on_behalf_of
  && Number.isInteger(rateBps) && rateBps > 0 && taxCents === Math.round((PRICE_CENTS * rateBps) / 10000);

const sellerBefore = await balanceOf(sellerAccountId);

// Confirmed with Stripe's documented test card, as the payment sheet does for a person. `return_url` is only there because
// Stripe asks for one when a payment could use a method that leaves the page; a card does not, and nothing is opened.
const confirmed = await stripe('POST', `payment_intents/${paymentIntentId}/confirm`, { payment_method: 'pm_card_visa', return_url: 'https://example.com/' });
console.log('confirmed with a test card (should be 200, succeeded):', confirmed.status, confirmed.body?.status, confirmed.body?.error ? `${confirmed.body.error.code || ''} ${confirmed.body.error.message || ''}` : '');
const finalized = await post(page, '/api/purchases/finalize', { paymentIntentId });
const purchase = finalized.body?.purchase;
console.log('finalize (should answer the purchase, with its tax):', finalized.status, JSON.stringify(purchase && { purchaseId: purchase.purchaseId, totalCents: purchase.totalCents, commissionCents: purchase.commissionCents, taxCents: purchase.taxCents, taxRateBps: purchase.taxRateBps, taxLocationCode: purchase.taxLocationCode }), finalized.body?.error || '');
const orderPlaced = confirmed.status === 200 && confirmed.body.status === 'succeeded'
  && [200, 201].includes(finalized.status) && typeof purchase?.purchaseId === 'string'
  && purchase.totalCents === PRICE_CENTS && purchase.commissionCents === commissionCents && purchase.taxCents === taxCents && purchase.taxRateBps === rateBps;

// Stripe makes a destination charge's transfer and takes the platform's fee a moment AFTER the payment reads succeeded (this
// file's first runs found neither on the charge seconds later, and the app's refund, which reads both before it sends
// anything, answered "could not be read from Stripe ... Try again in a moment" and moved nothing). So they are waited for,
// and the line says how long Stripe took: that is how soon after a sale a refund of a taxed order can go through.
let settledParts = null;
const waitStarted = Date.now();
for (let attempt = 0; attempt < 40 && !settledParts; attempt++) {
  if (attempt > 0) await new Promise((r) => setTimeout(r, 3000));
  const read = (await stripe('GET', `payment_intents/${paymentIntentId}?expand[]=latest_charge`)).body?.latest_charge;
  if (read?.transfer && read?.application_fee) settledParts = { seconds: Math.round((Date.now() - waitStarted) / 1000), reads: attempt + 1 };
}
console.log(`NOTE: the charge had its transfer and the platform's fee at Stripe ${settledParts ? `after ${settledParts.seconds} s (read ${settledParts.reads})` : 'at no point in two minutes'}`);

// What the seller holds once the order is paid: the whole charge was sent to them and commission + tax taken back, so the
// price less the commission, and none of the tax.
const sellerPaid = await balanceOf(sellerAccountId);
const sellerShareCents = PRICE_CENTS - commissionCents;
console.log('the seller\'s Stripe balance before and after the sale:', JSON.stringify(sellerBefore), JSON.stringify(sellerPaid), `(should be up by ${sellerShareCents})`);
const sellerHoldsNoTax = sellerPaid.total - sellerBefore.total === sellerShareCents;

// 2. The refund, the seller's own, through the app's real route.
// R is 99% of the price (#651); the tax goes back in full on top of it; the commission's share of R comes back off the fee.
const refundCents = Math.round(PRICE_CENTS * 0.99);
const feeBackCents = Math.round((commissionCents * refundCents) / PRICE_CENTS);
let refunded = { status: 0, body: null };
if (orderPlaced) refunded = await post(sellerPage, `/api/purchases/${purchase.purchaseId}/refund`, {});
console.log('the seller\'s refund (should be 200, refunded):', refunded.status, JSON.stringify({ refundedAt: Boolean(refunded.body?.purchase?.refundedAt), error: refunded.body?.error }));
const refundAnswered = refunded.status === 200 && Boolean(refunded.body?.purchase?.refundedAt);

// What Stripe holds now. The charge, its transfer and the platform's fee each keep a running total of what was sent back.
const after = (await stripe('GET', `payment_intents/${paymentIntentId}?expand[]=latest_charge.balance_transaction&expand[]=latest_charge.transfer.balance_transaction&expand[]=latest_charge.application_fee.balance_transaction`)).body;
const charge = after?.latest_charge || {};
const transfer = charge.transfer || {};
const fee = charge.application_fee || {};
const refunds = (await stripe('GET', `refunds?payment_intent=${paymentIntentId}&limit=10&expand[]=data.balance_transaction`)).body?.data || [];
const reversals = transfer.id ? (await stripe('GET', `transfers/${transfer.id}/reversals?limit=10&expand[]=data.balance_transaction`)).body?.data || [] : [];
const feeRefunds = fee.id ? (await stripe('GET', `application_fees/${fee.id}/refunds?limit=10&expand[]=data.balance_transaction`)).body?.data || [] : [];
console.log('at Stripe after the refund:', JSON.stringify({
  charge: { amount: charge.amount, refunded: charge.amount_refunded },
  refunds: refunds.map((r) => ({ amount: r.amount, status: r.status })),
  transfer: { amount: transfer.amount, reversed: transfer.amount_reversed, toTheSeller: transfer.destination === sellerAccountId },
  reversals: reversals.map((r) => ({ amount: r.amount, forThisOrder: r.metadata?.purchaseId === purchase?.purchaseId })),
  fee: { amount: fee.amount, refunded: fee.amount_refunded },
  feeRefunds: feeRefunds.map((r) => ({ amount: r.amount })),
}), `| should be: refunded ${refundCents + taxCents}, reversed ${refundCents}, fee refunded ${feeBackCents}`);
// #5187: what the buyer's bank statement would read for this charge, as Stripe worked it out, beside the order's own code.
// Reported, not checked: the words before the code are the test account's own.
console.log(`NOTE: the statement line Stripe made for this charge: ${JSON.stringify(charge.calculated_statement_descriptor)}; the order's code: ${JSON.stringify(purchase?.orderCode)}`);
// The buyer: one refund, of R + t, and nothing else.
const buyerRefundedRight = charge.amount === PRICE_CENTS + taxCents && charge.amount_refunded === refundCents + taxCents
  && refunds.length === 1 && refunds[0].amount === refundCents + taxCents;
// The seller's transfer: the whole charge went to them, and exactly R came back, in one reversal marked with the order.
const transferReversedRight = transfer.destination === sellerAccountId && transfer.amount === PRICE_CENTS + taxCents
  && transfer.amount_reversed === refundCents && reversals.length === 1 && reversals[0].amount === refundCents && reversals[0].metadata?.purchaseId === purchase?.purchaseId;
// The platform's fee: commission + tax was taken, and exactly the commission's share of R was given back to the seller.
const feeRefundedRight = fee.amount === commissionCents + taxCents && fee.amount_refunded === feeBackCents
  && (feeBackCents === 0 ? feeRefunds.length === 0 : feeRefunds.length === 1 && feeRefunds[0].amount === feeBackCents);

// The seller's balance: down by what they were sent back less the commission returned to them, which is their share of
// the price at 99% (to the cent's rounding). Nothing of the tax ever passed to them, so none had to come back.
const sellerAfter = await balanceOf(sellerAccountId);
const sellerDownCents = sellerPaid.total - sellerAfter.total;
console.log('the seller\'s Stripe balance after the refund:', JSON.stringify(sellerAfter), `down by ${sellerDownCents} (should be ${refundCents - feeBackCents}, which is ${sellerShareCents} at 99% to within a cent)`);
const sellerDownRight = sellerDownCents === refundCents - feeBackCents && Math.abs(sellerDownCents - sellerShareCents * 0.99) <= 1;

// The platform's own balance, from the movements Stripe recorded on it for this order (its test balance itself is shared
// with every other run, so it cannot be read before and after): the charge less Stripe's processing fee, the transfer out,
// the fee in, the refund out, the reversal in, the fee refund out. What is left should be the commission it kept on the 1%
// that is not refunded (nothing, when the commission's share rounds to all of it), less Stripe's fee on the charge, which a
// refund does not return. No tax is left: all of it came in with the fee and went back with the refund.
const netOf = (bt) => (bt && typeof bt === 'object' && Number.isInteger(bt.net) ? bt.net : null);
// A refund Stripe is still holding (its test account's available balance was short at that moment) has no movement recorded
// yet; it will be its amount, and the line below says so when that happened.
const refundHeld = refunds[0]?.status === 'pending' && netOf(refunds[0]?.balance_transaction) === null;
if (refundHeld) console.log(`NOTE: Stripe is holding the buyer's refund as pending, so its movement is counted as its amount (${refunds[0].amount})`);
const refundNet = refundHeld ? -refunds[0].amount : netOf(refunds[0]?.balance_transaction);
const movements = {
  charge: netOf(charge.balance_transaction), transfer: netOf(transfer.balance_transaction), fee: netOf(fee.balance_transaction),
  refund: refundNet, reversal: netOf(reversals[0]?.balance_transaction),
  feeRefund: feeBackCents === 0 ? 0 : netOf(feeRefunds[0]?.balance_transaction),
};
const stripeFeeCents = charge.balance_transaction && typeof charge.balance_transaction === 'object' ? charge.balance_transaction.fee : null;
const allRead = Object.values(movements).every((n) => n !== null) && Number.isInteger(stripeFeeCents);
const platformNetCents = allRead ? Object.values(movements).reduce((sum, n) => sum + n, 0) : null;
console.log('the platform\'s movements for this order at Stripe:', JSON.stringify(movements), `| Stripe's fee on the charge ${stripeFeeCents} | net ${platformNetCents} (should be ${commissionCents - feeBackCents} less Stripe's fee)`);
const platformKeepsRight = allRead && platformNetCents === commissionCents - feeBackCents - stripeFeeCents
  && movements.refund === -(refundCents + taxCents) && movements.reversal === refundCents && movements.fee === commissionCents + taxCents;

// Asked again, the refund is refused and nothing more moves at Stripe.
const again = orderPlaced ? await post(sellerPage, `/api/purchases/${purchase.purchaseId}/refund`, {}) : { status: 0 };
const chargeAgain = (await stripe('GET', `payment_intents/${paymentIntentId}?expand[]=latest_charge.transfer`)).body?.latest_charge || {};
console.log('the refund asked a second time (should be 409, and Stripe unchanged):', again.status, JSON.stringify({ refunded: chargeAgain.amount_refunded, reversed: chargeAgain.transfer?.amount_reversed }));
const refusedSecondTime = again.status === 409 && chargeAgain.amount_refunded === refundCents + taxCents && chargeAgain.transfer?.amount_reversed === refundCents;

// --- The same product bought through the cart, and its line refunded. A cart is a different shape at Stripe: one charge on
// the platform with no destination and no fee, and a Transfer the app makes for the seller's line (price less commission,
// never the tax). Its refund (finalizeRefundReversal's cart branch) sends the buyer 99% of the price plus all of the tax from
// that one charge and takes the seller's whole share back out of the Transfer; the 1% the buyer is not refunded stays with
// the platform. That, too, was only ever checked against a mock. ---
const cartSellerBefore = await balanceOf(sellerAccountId);
const added = await post(page, '/api/basket', { instanceId });
const cart = await post(page, '/api/basket/checkout', { expected: { [instanceId]: PRICE_CENTS }, shippingAddress: SHIPPING_ADDRESS });
console.log('cart: added', added.status, '| checkout (should be 200, the same price and tax):', cart.status, JSON.stringify({ totalCents: cart.body?.totalCents, taxCents: cart.body?.taxCents, error: cart.body?.error, code: cart.body?.code }));
let cartRight = false;
if (cart.status === 200 && typeof cart.body.paymentIntentId === 'string') {
  const cartIntentId = cart.body.paymentIntentId;
  const cartConfirmed = await stripe('POST', `payment_intents/${cartIntentId}/confirm`, { payment_method: 'pm_card_visa', return_url: 'https://example.com/' });
  let cartFinalized = await post(page, '/api/purchases/finalize', { paymentIntentId: cartIntentId });
  const cartPurchase = cartFinalized.body?.purchases?.[0];
  const transfersNow = async () => (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(cart.body.basketOrderId)}&limit=10`)).body?.data || [];
  let cartTransfers = await transfersNow();
  // The seller's Transfer is made by the app when the order is finalized; asking again is what the cron does if Stripe was not ready.
  for (let attempt = 0; attempt < 6 && cartTransfers.length === 0; attempt++) {
    await new Promise((r) => setTimeout(r, 5000));
    cartFinalized = await post(page, '/api/purchases/finalize', { paymentIntentId: cartIntentId });
    cartTransfers = await transfersNow();
  }
  const cartSellerPaid = await balanceOf(sellerAccountId);
  console.log('cart confirmed and finalized (should be succeeded, one purchase with its tax, one transfer of the price less the commission):', cartConfirmed.body?.status, cartFinalized.status,
    JSON.stringify(cartPurchase && { totalCents: cartPurchase.totalCents, commissionCents: cartPurchase.commissionCents, taxCents: cartPurchase.taxCents }), JSON.stringify(cartTransfers.map((t) => ({ amount: t.amount, toTheSeller: t.destination === sellerAccountId }))),
    '| the seller\'s balance:', JSON.stringify(cartSellerBefore), JSON.stringify(cartSellerPaid));
  const cartRefunded = cartPurchase ? await post(sellerPage, `/api/purchases/${cartPurchase.purchaseId}/refund`, {}) : { status: 0, body: null };
  const cartAfter = (await stripe('GET', `payment_intents/${cartIntentId}?expand[]=latest_charge.balance_transaction`)).body;
  const cartCharge = cartAfter?.latest_charge || {};
  const cartRefunds = (await stripe('GET', `refunds?payment_intent=${cartIntentId}&limit=10&expand[]=data.balance_transaction`)).body?.data || [];
  const cartTransfer = cartTransfers[0] ? (await stripe('GET', `transfers/${cartTransfers[0].id}?expand[]=balance_transaction`)).body : {};
  const cartReversals = cartTransfers[0] ? (await stripe('GET', `transfers/${cartTransfers[0].id}/reversals?limit=10&expand[]=data.balance_transaction`)).body?.data || [] : [];
  const cartSellerAfter = await balanceOf(sellerAccountId);
  const cartMoves = { charge: netOf(cartCharge.balance_transaction), transfer: netOf(cartTransfer.balance_transaction), refund: netOf(cartRefunds[0]?.balance_transaction), reversal: netOf(cartReversals[0]?.balance_transaction) };
  const cartStripeFee = cartCharge.balance_transaction && typeof cartCharge.balance_transaction === 'object' ? cartCharge.balance_transaction.fee : null;
  const cartNet = Object.values(cartMoves).every((n) => n !== null) ? Object.values(cartMoves).reduce((sum, n) => sum + n, 0) : null;
  console.log('the cart line\'s refund (should be 200):', cartRefunded.status, cartRefunded.body?.error || '', '| at Stripe:', JSON.stringify({
    charge: { amount: cartCharge.amount, refunded: cartCharge.amount_refunded }, refunds: cartRefunds.map((r) => ({ amount: r.amount, status: r.status })),
    transfer: { amount: cartTransfer.amount, reversed: cartTransfer.amount_reversed }, reversals: cartReversals.map((r) => ({ amount: r.amount })),
  }), `| should be: refunded ${refundCents + taxCents}, reversed ${sellerShareCents}`, '| the seller\'s balance after:', JSON.stringify(cartSellerAfter),
    '| the platform\'s movements:', JSON.stringify(cartMoves), `Stripe's fee ${cartStripeFee}, net ${cartNet} (should be ${PRICE_CENTS - refundCents} less Stripe's fee)`);
  cartRight = added.status === 201 && cart.body.totalCents === PRICE_CENTS + taxCents && cart.body.taxCents === taxCents
    && cartConfirmed.body?.status === 'succeeded' && [200, 201].includes(cartFinalized.status)
    && cartPurchase?.totalCents === PRICE_CENTS && cartPurchase.commissionCents === commissionCents && cartPurchase.taxCents === taxCents
    // One charge on the platform for price + tax, with no destination and no fee; one Transfer of the seller's share, no tax in it.
    && cartAfter.amount === PRICE_CENTS + taxCents && !cartAfter.transfer_data && !cartAfter.application_fee_amount
    && cartTransfers.length === 1 && cartTransfers[0].destination === sellerAccountId && cartTransfers[0].amount === sellerShareCents
    && cartSellerPaid.total - cartSellerBefore.total === sellerShareCents
    // The refund: the buyer gets 99% of the price and all of the tax, in one refund; the seller's whole share comes back, in one reversal.
    && cartRefunded.status === 200 && cartCharge.amount_refunded === refundCents + taxCents && cartRefunds.length === 1 && cartRefunds[0].amount === refundCents + taxCents
    && cartTransfer.amount_reversed === sellerShareCents && cartReversals.length === 1 && cartReversals[0].amount === sellerShareCents
    && cartSellerAfter.total === cartSellerBefore.total
    // The platform is left with the 1% of the price the buyer is not refunded, less Stripe's fee on the charge; no tax stays.
    && cartNet !== null && Number.isInteger(cartStripeFee) && cartNet === PRICE_CENTS - refundCents - cartStripeFee;
}

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working.
// A re-send of the payout form that Stripe refused (see the wait for the seller's account) leaves the browser's own line for that 400 on the
// seller's page. It is the one expected there; any other error still counts.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
// The refund asked a second time is refused with a 409 on purpose (checked above), and the browser writes one console line
// for it on the seller's page: that one line is this file's own doing. Any other 409 still counts.
if (again.status === 409) {
  const own = sellerErrors.findIndex((e) => /Failed to load resource: the server responded with a status of 409/.test(e));
  if (own >= 0) sellerErrors.splice(own, 1);
}
console.log('seller complete / shaped right / order placed / seller holds no tax / refund answered / buyer refunded right / transfer reversed right / fee refunded right / seller down right / platform keeps right / refused a second time:',
  sellerAccountComplete, shapedRight, orderPlaced, sellerHoldsNoTax, refundAnswered, buyerRefundedRight, transferReversedRight, feeRefundedRight, sellerDownRight, platformKeepsRight, refusedSecondTime,
  '| the cart line right:', cartRight);
const pass = sellerAccountComplete && shapedRight && orderPlaced && sellerHoldsNoTax && refundAnswered && buyerRefundedRight && transferReversedRight && feeRefundedRight
  && sellerDownRight && platformKeepsRight && refusedSecondTime && cartRight && errors.length === 0 && sellerErrors.length === 0;
await browser.close();
await sellerBrowser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
const LABEL = 'Stripe test mode: refunding a taxed order sends the buyer 99% of the price and all of the tax, takes exactly the price part back from the seller, and leaves no tax with anyone';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
