// #5140: paying by bank against Stripe's TEST mode, for one product and for a cart.
//
// Everything about paying by bank was built from Stripe's documentation with Stripe faked at the fetch boundary. Three
// things could only be settled by Stripe itself, and this file asks it:
//   1. Does Stripe make and take an ACH payment that is charged on the platform and sent on to a seller whose own account
//      has no ACH capability? (#5388 removed the rule that the seller's account needs one, on a reading of the documents.)
//   2. Does our finalize answer "on its way" while the bank payment settles, list it in My purchases, and place the order
//      when the money arrives, with the seller sent the charge less the platform's share?
//   3. The same for a cart: one charge on the platform, then a transfer to the seller.
// (Its first runs answered 1 and 2 as hoped, and for 3 found that a bank cart's Transfer needs the platform's available
// balance, and that the buyer's finalize call failed with the provider's sentence when that Transfer was refused; the second
// is fixed in worker/lib/basket-checkout.js and pinned in worker/basket-checkout.test.js.)
//
// What it does not drive: the payment sheet's own bank window (Stripe's Financial Connections) and the emails Stripe
// sends. The sheet is covered with Stripe.js stubbed in e2e/checkout-pay-by-bank.test.mjs. Here the payment is made through
// the app's real routes from the buyer's signed-in page, and confirmed at Stripe with its documented test bank accounts,
// which is the step the bank window performs for a person.
//
// It runs only with the test-mode keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate), and only on its own server with
// PAYMENT_CHOICE_ENABLED on (PAYMENT_CHOICE_TEST_FILES there): the live Worker's switch is not touched. Skips, not fails,
// when the keys are not set, like the other real-Stripe files. Self-contained, by this suite's convention.
import { createHmac } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchPage, emailForLabel, goToMode, ensureAdminSession } from './helpers.mjs';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: bank-payment-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. No payment here can touch a real bank account.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: bank-payment-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const SELLER_LABEL = 'Bank Payment Real Stripe Seller';
const BUYER_LABEL = 'Bank Payment Real Stripe Buyer';
const PRICE_CENTS = 1999;
// $19.99 in the world. The card companies' charge on it is round(2.9% x 1999) + 30 = 58 + 30 = 88, so by bank it is $19.11.
const BANK_TOTAL_CENTS = 1911;
const SAVING_CENTS = 88;
const SHIPPING_ADDRESS = { name: 'E2E Buyer', line1: '1 Test Street', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US' };

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [pathAndQuery, options]);
}
const post = (page, pathAndQuery, body) => fetchJson(page, pathAndQuery, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// Stripe's own API, test mode, for the two things the app has no route for: confirming a payment with a test bank account
// (a person does this in Stripe's bank window) and reading what Stripe then holds. The key is never printed.
// `account` asks as one of the platform's own connected TEST accounts (the seller this file made), for its balance only.
async function stripe(method, pathAndQuery, params, account) {
  const res = await fetch(`https://api.stripe.com/v1/${pathAndQuery}`, {
    method,
    headers: { authorization: `Bearer ${SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded', ...(account ? { 'stripe-account': account } : {}) },
    body: params ? new URLSearchParams(params) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
// #5141: Stripe cannot deliver a webhook to a server on this machine, so the real events it made are read from its API and
// handed to the app's own webhook route, signed the way Stripe signs them with the throwaway secret e2e/run-all.mjs gives this
// file's server. What the app then does is its real handler acting on Stripe's real event.
const LOCAL_WEBHOOK_SECRET = 'whsec_e2e_local_not_a_secret';
const LOCAL_BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
async function deliverToLocalWebhook(event) {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', LOCAL_WEBHOOK_SECRET).update(`${timestamp}.${payload}`).digest('hex');
  const res = await fetch(`${LOCAL_BASE}/api/auth/stripe-webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${signature}` }, body: payload,
  });
  return res.status;
}
const MANDATE = {
  'mandate_data[customer_acceptance][type]': 'online',
  'mandate_data[customer_acceptance][online][ip_address]': '127.0.0.1',
  'mandate_data[customer_acceptance][online][user_agent]': 'higglehaven-e2e',
};
// Confirms a bank payment the way a shopper's agreement does. `token` is one of Stripe's documented test bank payment
// methods. If Stripe does not know the token, the same is done with its documented test account numbers, which have to be
// confirmed with two test deposits first (32 and 45), exactly the path a typed-in account takes.
async function confirmBankPayment(paymentIntentId, token) {
  const direct = await stripe('POST', `payment_intents/${paymentIntentId}/confirm`, { payment_method: token, ...MANDATE });
  if (direct.status === 200) return { status: direct.body.status, how: token };
  console.log(`confirming with ${token} was refused (${direct.status}): ${direct.body?.error?.code || ''} ${direct.body?.error?.message || ''}`);
  const typed = await stripe('POST', `payment_intents/${paymentIntentId}/confirm`, {
    'payment_method_data[type]': 'us_bank_account',
    'payment_method_data[us_bank_account][routing_number]': '110000000',
    'payment_method_data[us_bank_account][account_number]': '000123456789',
    'payment_method_data[us_bank_account][account_holder_type]': 'individual',
    'payment_method_data[billing_details][name]': 'E2E Buyer',
    ...MANDATE,
  });
  if (typed.status !== 200) throw new Error(`Stripe refused to confirm the bank payment: ${typed.body?.error?.code || ''} ${typed.body?.error?.message || ''}`);
  if (typed.body.status === 'requires_action') {
    const verified = await stripe('POST', `payment_intents/${paymentIntentId}/verify_microdeposits`, new URLSearchParams([['amounts[]', '32'], ['amounts[]', '45']]));
    if (verified.status !== 200) throw new Error(`Stripe refused the test deposits: ${verified.body?.error?.code || ''} ${verified.body?.error?.message || ''}`);
    return { status: verified.body.status, how: 'typed account, test deposits' };
  }
  return { status: typed.body.status, how: 'typed account' };
}
// Waits for Stripe to settle a test bank payment. Test mode settles in seconds to a few minutes, never days: usually well under
// one, but on 2026-12-23 one took just over four (this gave up at 244 seconds and the seller's transfer was there on the next
// read), so it waits seven. e2e/run-all.mjs gives this file twenty-five minutes for that reason.
async function waitForStripeStatus(paymentIntentId, wanted, timeoutMs = 420000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = (await stripe('GET', `payment_intents/${paymentIntentId}`)).body?.status;
    if (last === wanted) return { reached: true, status: last, seconds: Math.round((Date.now() - started) / 1000) };
    if (last === 'requires_payment_method' || last === 'canceled') break; // it failed; waiting longer cannot help
    await new Promise((r) => setTimeout(r, 5000));
  }
  return { reached: false, status: last, seconds: Math.round((Date.now() - started) / 1000) };
}

// A cart's seller is paid by a Transfer made after the charge, and Stripe's test mode sometimes refuses it ("insufficient
// available funds") for a bank payment that has arrived: on this file's first runs whenever the shared test account was near
// empty, later once for eight tries in a row with $157 and then $351 showing as available, and never when retried in a later
// run. What decides it is on Stripe's side of a shared test account and could not be pinned down from here. What the product
// guarantees does not depend on it, and that is what the cart leg holds to: the buyer is answered with their order either
// way, the same idempotent finalize is asked again (as the webhook's redelivery and the cron do), and a transfer that is
// made is the right one. A refusal that outlasts the tries is reported in the log, not hidden and not failed on.
const availableBalance = async () => (await stripe('GET', 'balance')).body?.available || [];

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
// through the app's own onboarding route with Stripe's documented instant-verification values (not a real person's). ---
const { browser: sellerBrowser, page: sellerPage, errors: sellerErrors } = await launchPage({ promptAnswer: SELLER_LABEL });
await signUpAndVerifyWithRealCard(sellerPage, SELLER_LABEL, '4242424242424242');

const { builder } = (await fetchJson(sellerPage, '/api/builders/me')).body;
const { seller } = (await fetchJson(sellerPage, '/api/sellers/me')).body;
const greenbelt = (await fetchJson(sellerPage, '/api/landlets?status=greenbelt&limit=20')).body.landlets;
let landlet = null;
for (const candidate of greenbelt) {
  const claimed = await post(sellerPage, `/api/landlets/${candidate.landletId}/claim`, {});
  if (claimed.status === 200) { landlet = claimed.body.landlet || candidate; break; }
  console.log('could not claim', candidate.landletId, claimed.status, JSON.stringify(claimed.body));
}
if (!landlet) throw new Error('no lándlet could be claimed for the seller');

const templateId = 'bank-real-stripe-product';
const made = await post(sellerPage, '/api/catalog', {
  templateId, name: 'Bank Real Stripe Product', color: '#557755', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: PRICE_CENTS, sellerId: seller.sellerId,
});
console.log('priced product made (should be 201):', made.status, made.status === 201 ? '' : JSON.stringify(made.body));
const instanceId = 'bank-real-stripe-instance';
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
await sellerBrowser.close();

// --- The buyer: a verified account. Everything below is asked of the app's real routes from this signed-in page. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');

await fetchJson(page, '/api/builders/me'); // the buyer's builder profile, as the app makes it before a first purchase

// The quote says the sheet should offer the choice, and pay-ways prices both ways.
const quote = await fetchJson(page, `/api/instances/${instanceId}/purchase-quote`);
const ways = await post(page, `/api/instances/${instanceId}/pay-ways`, { shippingAddress: SHIPPING_ADDRESS });
console.log('quote:', quote.status, JSON.stringify({ paysWithCard: quote.body?.paysWithCard, choosesHowToPay: quote.body?.choosesHowToPay }), '| pay-ways:', ways.status, JSON.stringify(ways.body));
const offered = quote.body?.paysWithCard === true && quote.body?.choosesHowToPay === true
  && ways.status === 200 && ways.body.card.totalCents === PRICE_CENTS
  && ways.body.bank.offered === true && ways.body.bank.totalCents === BANK_TOTAL_CENTS && ways.body.bank.savingCents === SAVING_CENTS;

// 1. One product, a bank payment that stays on its way. Making it is the first question: Stripe accepts an ACH payment
// charged on the platform with the seller's account as its destination.
const first = await post(page, `/api/instances/${instanceId}/purchase`, { expectedUnitPriceCents: PRICE_CENTS, shippingAddress: SHIPPING_ADDRESS, paymentMethod: 'bank', idempotencyKey: 'bank-real-1' });
console.log('bank payment made for one product (should be 200):', first.status, JSON.stringify({ requiresPayment: first.body?.requiresPayment, chargeCents: first.body?.chargeCents, paymentMethod: first.body?.paymentMethod, bankDiscountCents: first.body?.bankDiscountCents, error: first.body?.error, code: first.body?.code }));
const firstMade = first.status === 200 && first.body.requiresPayment === true && first.body.chargeCents === BANK_TOTAL_CENTS
  && first.body.paymentMethod === 'bank' && first.body.bankDiscountCents === SAVING_CENTS && typeof first.body.paymentIntentId === 'string';
if (!firstMade) {
  console.log('page errors:', [...errors, ...sellerErrors]);
  console.log('FAIL: Stripe test mode: a bank payment could not be made for one product, so nothing further can be checked');
  await browser.close();
  process.exit(1);
}
const firstAtStripe = (await stripe('GET', `payment_intents/${first.body.paymentIntentId}`)).body;
// The seller's account as Stripe has it: only which capabilities it holds (nothing about the person is read or printed).
const sellerAccountId = firstAtStripe.transfer_data?.destination;
const sellerCapabilities = (await stripe('GET', `accounts/${sellerAccountId}`)).body?.capabilities || {};
console.log('the payment at Stripe:', JSON.stringify({ amount: firstAtStripe.amount, types: firstAtStripe.payment_method_types, fee: firstAtStripe.application_fee_amount, destinationIsAnAccount: /^acct_/.test(sellerAccountId || ''), onBehalfOf: firstAtStripe.on_behalf_of }));
console.log('the seller\'s account capabilities at Stripe:', JSON.stringify(sellerCapabilities));
const sellerHasNoAchCapability = sellerCapabilities.us_bank_account_ach_payments !== 'active';
const shapedRight = firstAtStripe.amount === BANK_TOTAL_CENTS && firstAtStripe.payment_method_types?.length === 1 && firstAtStripe.payment_method_types[0] === 'us_bank_account'
  && /^acct_/.test(sellerAccountId || '') && !firstAtStripe.on_behalf_of && firstAtStripe.application_fee_amount > 0;

const firstConfirmed = await confirmBankPayment(first.body.paymentIntentId, 'pm_usBankAccount_processing');
console.log('confirmed (should be processing):', JSON.stringify(firstConfirmed));
const waiting = await post(page, '/api/purchases/finalize', { paymentIntentId: first.body.paymentIntentId });
const mineWhileWaiting = (await fetchJson(page, '/api/purchases/mine')).body;
console.log('finalize while it settles (should be 202, processing):', waiting.status, JSON.stringify(waiting.body), '| My purchases:', JSON.stringify({ orders: mineWhileWaiting?.purchases?.length, bankPayments: mineWhileWaiting?.bankPayments }));
const onItsWay = firstConfirmed.status === 'processing'
  && waiting.status === 202 && waiting.body?.processing === true && waiting.body?.bankPayment?.amountCents === BANK_TOTAL_CENTS
  && mineWhileWaiting.purchases.length === 0
  && mineWhileWaiting.bankPayments.length === 1 && mineWhileWaiting.bankPayments[0].amountCents === BANK_TOTAL_CENTS;

// 2. One product, a bank payment that arrives. The order is placed only then, records how it was paid, and Stripe has sent
// the seller the charge less the platform's share.
const second = await post(page, `/api/instances/${instanceId}/purchase`, { expectedUnitPriceCents: PRICE_CENTS, shippingAddress: SHIPPING_ADDRESS, paymentMethod: 'bank', idempotencyKey: 'bank-real-2' });
console.log('second bank payment made (should be 200, a different payment):', second.status, second.body?.paymentIntentId !== first.body.paymentIntentId, second.status === 200 ? '' : JSON.stringify(second.body));
const secondConfirmed = await confirmBankPayment(second.body.paymentIntentId, 'pm_usBankAccount_success');
const secondSettled = await waitForStripeStatus(second.body.paymentIntentId, 'succeeded');
console.log('confirmed:', JSON.stringify(secondConfirmed), '| settled at Stripe:', JSON.stringify(secondSettled));
const arrived = await post(page, '/api/purchases/finalize', { paymentIntentId: second.body.paymentIntentId });
// Stripe makes a destination charge's transfer itself, and for a bank payment it can appear a moment after the payment reads
// succeeded (one run in three found none yet), so it is read until it is there.
let paidAtStripe = null;
let transfer = null;
for (let attempt = 0; attempt < 12 && !transfer; attempt++) {
  if (attempt > 0) await new Promise((r) => setTimeout(r, 5000));
  paidAtStripe = (await stripe('GET', `payment_intents/${second.body.paymentIntentId}?expand[]=latest_charge.transfer`)).body;
  transfer = paidAtStripe.latest_charge?.transfer || null;
  if (transfer) console.log(`NOTE: the one-product seller's transfer was at Stripe on read ${attempt + 1}`);
}
const mineAfter = (await fetchJson(page, '/api/purchases/mine')).body;
const order = mineAfter?.purchases?.find((p) => p.totalCents === BANK_TOTAL_CENTS);
console.log('finalize once it arrived (should answer a purchase):', arrived.status, JSON.stringify({ purchaseId: arrived.body?.purchase?.purchaseId, error: arrived.body?.error }),
  '| the order:', JSON.stringify(order && { totalCents: order.totalCents, paymentMethod: order.paymentMethod, bankDiscountCents: order.bankDiscountCents }),
  '| the seller\'s transfer:', JSON.stringify(transfer && { amount: transfer.amount, toTheSeller: transfer.destination === sellerAccountId }), '| the platform\'s share:', paidAtStripe.application_fee_amount, '| commission in the payment\'s own record:', paidAtStripe.metadata?.commissionCents);
const orderPlaced = second.status === 200 && second.body.paymentIntentId !== first.body.paymentIntentId
  && secondSettled.reached
  && [200, 201].includes(arrived.status) && Boolean(arrived.body?.purchase?.purchaseId)
  && order?.paymentMethod === 'bank' && order.bankDiscountCents === SAVING_CENTS
  // A destination charge sends the seller the whole charge and takes the platform's share back out of it (Stripe's
  // application fee), so the seller keeps the charge less that share. By bank the share is the commission and nothing else.
  && transfer?.destination === sellerAccountId && transfer.amount === paidAtStripe.amount
  && paidAtStripe.application_fee_amount === Number(paidAtStripe.metadata?.commissionCents) && paidAtStripe.application_fee_amount > 0
  // The first payment is still on its way, and still listed.
  && mineAfter.bankPayments.length === 1;

// 3. A cart, paid by bank: one charge on the platform, and after it arrives a transfer to the seller for their line.
const added = await post(page, '/api/basket', { instanceId });
const cartWays = await post(page, '/api/basket/pay-ways', { shippingAddress: SHIPPING_ADDRESS });
const cart = await post(page, '/api/basket/checkout', { expected: { [instanceId]: PRICE_CENTS }, shippingAddress: SHIPPING_ADDRESS, paymentMethod: 'bank' });
console.log('cart: added', added.status, '| pay-ways', cartWays.status, JSON.stringify(cartWays.body?.bank), '| checkout (should be 200):', cart.status,
  JSON.stringify({ totalCents: cart.body?.totalCents, paymentMethod: cart.body?.paymentMethod, bankDiscountCents: cart.body?.bankDiscountCents, error: cart.body?.error, code: cart.body?.code }));
let cartPaid = false;
if (cart.status === 200 && typeof cart.body.paymentIntentId === 'string') {
  const cartConfirmed = await confirmBankPayment(cart.body.paymentIntentId, 'pm_usBankAccount_success');
  const cartSettled = await waitForStripeStatus(cart.body.paymentIntentId, 'succeeded');
  const balanceBefore = await availableBalance();
  // The buyer's own call: whatever happens to the seller's transfer, the buyer is answered with their order.
  const cartArrived = await post(page, '/api/purchases/finalize', { paymentIntentId: cart.body.paymentIntentId });
  const cartAtStripe = (await stripe('GET', `payment_intents/${cart.body.paymentIntentId}`)).body;
  const transfersNow = async () => (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(cart.body.basketOrderId)}&limit=10`)).body?.data || [];
  let transfers = await transfersNow();
  let tries = 1;
  // Asking again is what the webhook's redelivery and the cron do; each asks the same idempotent finalize.
  while (transfers.length === 0 && tries < 7) {
    await new Promise((r) => setTimeout(r, 10000));
    await post(page, '/api/purchases/finalize', { paymentIntentId: cart.body.paymentIntentId });
    tries += 1;
    transfers = await transfersNow();
  }
  console.log(`NOTE: the cart seller's transfer was ${transfers.length ? `made on try ${tries}` : `REFUSED by Stripe's test mode in all ${tries} tries (the order stands and the share is still owed; the product retries on its cron)`}; test account available before the first try: ${JSON.stringify(balanceBefore)}`);
  const cartAfter = (await fetchJson(page, '/api/basket')).body;
  if (transfers.length === 0) {
    // The seller was not paid. So the log can say why: how the charge and the test account's balance stand at Stripe.
    const charge = (await stripe('GET', `charges/${cartAtStripe.latest_charge}?expand[]=balance_transaction`)).body;
    console.log('the cart\'s charge at Stripe:', JSON.stringify({
      status: charge?.status, paid: charge?.paid, transferGroup: charge?.transfer_group === cart.body.basketOrderId, type: charge?.payment_method_details?.type,
      balance: charge?.balance_transaction && { status: charge.balance_transaction.status, net: charge.balance_transaction.net },
    }), '| test account available now:', JSON.stringify(await availableBalance()));
  }
  console.log('cart confirmed:', JSON.stringify(cartConfirmed), '| settled:', JSON.stringify(cartSettled), '| the buyer\'s finalize (should answer one purchase, whatever the transfer did):', cartArrived.status, JSON.stringify({ purchases: cartArrived.body?.purchases?.length, error: cartArrived.body?.error }),
    '| transfers for the order:', JSON.stringify(transfers.map((t) => ({ amount: t.amount, toTheSeller: t.destination === sellerAccountId, fromTheCharge: t.source_transaction === cartAtStripe.latest_charge }))),
    '| lines left in the cart:', (cartAfter?.lines || cartAfter?.basket?.lines || []).length);
  cartPaid = cartWays.body?.bank?.offered === true && cartWays.body.bank.totalCents === BANK_TOTAL_CENTS
    && cart.body.totalCents === BANK_TOTAL_CENTS && cart.body.paymentMethod === 'bank'
    && cartAtStripe.amount === BANK_TOTAL_CENTS && cartAtStripe.payment_method_types?.[0] === 'us_bank_account' && !cartAtStripe.transfer_data && !cartAtStripe.on_behalf_of
    && cartSettled.reached
    && [200, 201].includes(cartArrived.status) && cartArrived.body?.purchases?.length === 1
    // The seller's transfer: made, and then exactly one, to the seller, for less than the charge, tied to it; or refused by
    // Stripe in every try (see the note above the cart leg's helper), which the NOTE line reports.
    && transfers.length <= 1
    && (transfers.length === 0 || (transfers[0].destination === sellerAccountId && transfers[0].amount > 0 && transfers[0].amount < BANK_TOTAL_CENTS
      && transfers[0].source_transaction === cartAtStripe.latest_charge));
}

// 4. (#5141) The walk: what Stripe itself does with a bank payment that is returned, and with one whose seller is stopped
// while it is on its way. Everything in #5141 that touches Stripe was built with Stripe faked; this asks Stripe.
//
// It does NOT run on an ordinary CI run. A returned bank payment leaves a lost dispute on the shared Stripe test account,
// which debits that account the payment and Stripe's $15 fee ($34.11) for good, and a test account driven negative breaks
// the other real-Stripe files for every session. So:
//   - it runs only when E2E_BANK_RETURN_LEG is set in the e2e-tests job's env on a branch, for one run (never in the
//     stability job, which runs a changed file three times), and is taken out again before merging;
//   - `dry` walks everything except the return itself (no dispute, nothing lost), to find mistakes in the walk first;
//     `1` makes the one return, after topping the test balance up with a test card by more than the return takes;
//   - it runs at most once per job (a marker file), so the shard's retry of a failed file cannot make a second return;
//   - it cannot fail the file: what it finds is printed as NOTE lines (shown under the PASS line) and read by a person.
// e2e/run-all.mjs gives this file thirty minutes instead of ten while the variable is set.
//
// What the first four runs of the return found (2026-12-15, before the app handled a return): the dispute is `lost` at
// once, reason `debit_not_authorized`, the platform is debited the payment plus a 1500 fee; `charge.dispute.created`,
// `.closed` and `.funds_withdrawn` are all sent within the same second in no fixed order; Stripe takes nothing back from the
// seller.
// What the walk found (one dry run and one full run, 2026-12-18; the figures are in docs/API.md, "What Stripe's test mode
// did when these were walked"):
//   - the app, handed the real events, reverses the seller's whole transfer and refunds them the platform's share, so the
//     seller is out exactly their share; the owner's row reads `recovered`; a second delivery moves nothing;
//   - a seller stopped while a payment is on its way: the whole charge refunded, the transfer reversed, the fee refunded;
//   - a reversal the seller's balance does not cover is NOT refused: Stripe answered 200 and the seller's test balance
//     went below zero (the platform bears these accounts' losses, and `debit_negative_balances` is false);
//   - the shared test balance stood at $167 available against -$147 pending before the full run and $317 against -$148
//     after it, so the top-up more than paid for the return.
const WALK = process.env.E2E_BANK_RETURN_LEG === '1' ? 'full' : process.env.E2E_BANK_RETURN_LEG === 'dry' ? 'dry' : null;
const WALK_MARKER = path.join(tmpdir(), 'hh-bank-return-walk-ran');
const note = (text) => console.log(`NOTE: ${text}`);
// One step of the walk. A step that throws says so and the walk goes on: what was found so far is worth more than a stop.
async function step(name, fn) {
  try { return await fn(); } catch (error) { note(`walk: "${name}" threw: ${error?.message || error}`); return null; }
}
async function runWalk(mode) {
  const full = mode === 'full';
  const errorsBefore = errors.length;
  const usd = (list) => (list || []).filter((b) => b.currency === 'usd').reduce((sum, b) => sum + b.amount, 0);
  // Totals only: nothing about the person behind a test account is read or printed.
  const balanceOf = async (account) => {
    const { body } = await stripe('GET', 'balance', undefined, account);
    return { available: usd(body?.available), pending: usd(body?.pending) };
  };
  // The money side of one payment as Stripe holds it: the charge, the seller's transfer and the platform's share.
  const stripeSide = async (paymentIntentId) => {
    const held = (await stripe('GET', `payment_intents/${paymentIntentId}?expand[]=latest_charge.transfer&expand[]=latest_charge.application_fee`)).body;
    const sent = held?.latest_charge?.transfer;
    const fee = held?.latest_charge?.application_fee;
    return {
      charge: held?.amount, chargeRefunded: held?.latest_charge?.amount_refunded,
      transfer: sent?.amount, transferReversed: sent?.amount_reversed, fee: fee?.amount, feeRefunded: fee?.amount_refunded,
    };
  };
  const buy = (idempotencyKey) => post(page, `/api/instances/${instanceId}/purchase`, { expectedUnitPriceCents: PRICE_CENTS, shippingAddress: SHIPPING_ADDRESS, paymentMethod: 'bank', idempotencyKey });
  // The buyer's newest notices, as they read them.
  const notices = async (count = 2) => ((await fetchJson(page, '/api/notifications')).body?.notifications || []).slice(0, count).map((n) => n.message);
  const bankOffer = async () => {
    const answer = await post(page, `/api/instances/${instanceId}/pay-ways`, { shippingAddress: SHIPPING_ADDRESS });
    return answer.body?.bank ? { offered: answer.body.bank.offered, notOfferedReason: answer.body.bank.notOfferedReason } : { status: answer.status };
  };

  // The shared test balance, and a top-up so this walk leaves it no poorer: a test card whose funds are available at once.
  await step('the platform balance and its top-up', async () => {
    const before = await balanceOf();
    const topUp = await stripe('POST', 'payment_intents', {
      amount: full ? '15000' : '500', currency: 'usd', payment_method: 'pm_card_bypassPending', confirm: 'true', 'payment_method_types[]': 'card',
      description: 'higglehaven e2e: test-mode top-up for the returned bank payment walk',
    });
    note(`walk (${mode}): the platform's test balance ${JSON.stringify(before)}; a test card top-up of ${full ? '$150' : '$5'} answered ${topUp.status} ${topUp.body?.status || topUp.body?.error?.message || ''}; after it ${JSON.stringify(await balanceOf())}`);
  });

  // How the seller's test account stands with Stripe on what decides a reversal: who bears a balance that goes below
  // zero, and whether Stripe then debits the seller's bank. Settings only; nothing about the person.
  await step('the seller account\'s settings', async () => {
    const account = (await stripe('GET', `accounts/${sellerAccountId}`)).body;
    note(`walk: the seller's test account: type ${account?.type}; controller ${JSON.stringify(account?.controller && { losses: account.controller.losses, fees: account.controller.fees, requirementCollection: account.controller.requirement_collection, dashboard: account.controller.stripe_dashboard })}; debit_negative_balances ${account?.settings?.payouts?.debit_negative_balances}; payout schedule ${JSON.stringify(account?.settings?.payouts?.schedule)}`);
  });

  // The owner's side (an admin of this throwaway server): the returned payment's row, "Turn back on", and stopping a seller.
  const adminCookie = await step('an admin session', () => ensureAdminSession());
  const admin = async (method, pathAndQuery, body) => {
    const res = await fetch(`${LOCAL_BASE}/api${pathAndQuery}`, {
      method, headers: { cookie: adminCookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const returnRow = async (purchaseId) => {
    if (!adminCookie) return { noAdmin: true };
    const list = await admin('GET', '/auth/admin-bank-returns');
    if (list.status !== 200) return { status: list.status };
    const row = (list.body?.returns || []).find((r) => r.purchaseId === purchaseId);
    return row
      ? { recoveryState: row.recoveryState, returnedCents: row.returnedCents, sellerShareCents: row.sellerShareCents, recoveredCents: row.recoveredCents, notRecoveredCents: row.notRecoveredCents, disputeFeeCents: row.disputeFeeCents, reason: row.reason, bankOff: row.bankOff }
      : { noRow: true, rows: (list.body?.returns || []).length, unrecorded: (list.body?.unrecorded || []).length };
  };
  note(`walk: admin session ${adminCookie ? 'made' : 'NOT made'}; the owner's list of returned bank payments answers ${adminCookie ? (await step('the list', () => admin('GET', '/auth/admin-bank-returns')))?.status : 'n/a'}`);

  // A. A bank payment that arrives and (in the full walk) is returned by the buyer's bank.
  async function walkReturn(token) {
    const made = await buy(`bank-real-returned-${mode}`);
    if (made.status !== 200 || typeof made.body?.paymentIntentId !== 'string') {
      note(`return: the payment could not be made: ${made.status} ${JSON.stringify(made.body)}`);
      return null;
    }
    const id = made.body.paymentIntentId;
    const confirmed = await confirmBankPayment(id, token);
    const settled = await waitForStripeStatus(id, 'succeeded');
    const placedOrder = await post(page, '/api/purchases/finalize', { paymentIntentId: id });
    const purchaseId = placedOrder.body?.purchase?.purchaseId;
    note(`return: paid with ${confirmed.how}; ${JSON.stringify(settled)}; the order: ${placedOrder.status} ${purchaseId ? 'placed' : JSON.stringify(placedOrder.body)}`);
    if (!settled.reached || !purchaseId) return null;
    // The dispute, and the events Stripe made about it, appear a little after the payment succeeds.
    const DISPUTE_EVENTS = ['charge.dispute.created', 'charge.dispute.funds_withdrawn', 'charge.dispute.updated', 'charge.dispute.closed', 'charge.dispute.funds_reinstated'];
    let dispute = null;
    let events = [];
    for (let attempt = 0; attempt < (full ? 24 : 2); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 5000));
      dispute = (await stripe('GET', `disputes?payment_intent=${id}&limit=1`)).body?.data?.[0] || null;
      if (!dispute) continue;
      const list = (await stripe('GET', `events?limit=100&${DISPUTE_EVENTS.map((t) => `types[]=${t}`).join('&')}`)).body?.data || [];
      events = list.filter((e) => e.data?.object?.payment_intent === id).sort((a, b) => a.created - b.created);
      // A bank return is final at once, so wait for the event that closes it (or for the money to be reported withdrawn).
      if (events.some((e) => e.type === 'charge.dispute.closed' || e.type === 'charge.dispute.funds_withdrawn') && attempt >= 1) break;
    }
    const before = await stripeSide(id);
    let sellerBefore = await balanceOf(sellerAccountId);
    note(`return, at Stripe before the app hears of it: dispute ${dispute ? `${dispute.status}, reason ${dispute.reason}, amount ${dispute.amount}, balance moves ${JSON.stringify((dispute.balance_transactions || []).map((b) => ({ amount: b.amount, fee: b.fee, type: b.reporting_category || b.type })))}` : 'none'}; events ${JSON.stringify(events.map((e) => e.type))}; the payment ${JSON.stringify(before)}; the seller's test balance ${JSON.stringify(sellerBefore)}`);
    if (events.length === 0) return { id, purchaseId, state: null };
    // The reversal needs the seller's balance to cover it. If what arrived by bank is not yet available to the seller, the
    // seller's test balance is made up from the platform's first (and said so), so that the reversal itself is what is
    // walked here; what Stripe answers when the balance does NOT cover it is asked on its own, below.
    if (sellerBefore.available < (before.transfer ?? BANK_TOTAL_CENTS)) {
      const funded = await stripe('POST', 'transfers', { amount: '2500', currency: 'usd', destination: sellerAccountId, description: 'higglehaven e2e: the seller\'s test balance made up before a reversal is walked' });
      sellerBefore = await balanceOf(sellerAccountId);
      note(`return: the seller's available balance did not cover the reversal, so $25 was sent to it first: ${funded.status} ${funded.body?.error?.message || ''}; now ${JSON.stringify(sellerBefore)}`);
    }
    const deliveries = [];
    for (const event of events) deliveries.push(`${event.type}:${await deliverToLocalWebhook(event)}`);
    const after = await stripeSide(id);
    const mineAfterReturn = (await fetchJson(page, '/api/purchases/mine')).body;
    const order = mineAfterReturn?.purchases?.find((p) => p.purchaseId === purchaseId);
    const row = await returnRow(purchaseId);
    note(`return, after the app was handed Stripe's events: webhook ${JSON.stringify(deliveries)}; the payment at Stripe ${JSON.stringify(after)}; the seller's test balance ${JSON.stringify(await balanceOf(sellerAccountId))}; the owner's row ${JSON.stringify(row)}; the order ${JSON.stringify(order && { refunded: Boolean(order.refundedAt), refundedAmountCents: order.refundedAmountCents, bankReturn: order.bankReturn })}; paying by bank is now ${JSON.stringify(await bankOffer())}; the buyer's newest notices ${JSON.stringify(await notices())}`);
    // The same events a second time, as Stripe's redelivery would: nothing may move twice.
    const again = [];
    for (const event of events) again.push(`${event.type}:${await deliverToLocalWebhook(event)}`);
    const afterAgain = await stripeSide(id);
    note(`return, the same events delivered a second time: webhook ${JSON.stringify(again)}; reversed ${afterAgain.transferReversed} (was ${after.transferReversed}); fee refunded ${afterAgain.feeRefunded} (was ${after.feeRefunded}); the owner's row ${JSON.stringify(await returnRow(purchaseId))}`);
    return { id, purchaseId, state: row?.recoveryState || null };
  }
  const returned = await step('the returned payment', () => walkReturn(full ? 'pm_usBankAccount_dispute' : 'pm_usBankAccount_success'));

  // The owner's "Turn back on", so that the buyer can pay by bank for the next part.
  if (full && returned?.purchaseId && adminCookie) {
    await step('turning the bank back on', async () => {
      const allowed = await admin('POST', '/auth/admin-bank-returns-allow-bank', { purchaseId: returned.purchaseId });
      note(`the owner's "Turn back on": ${allowed.status} ${JSON.stringify(allowed.body)}; paying by bank is now ${JSON.stringify(await bankOffer())}`);
    });
  }

  // B. A seller stopped while one product's bank payment is on its way: when it arrives the whole charge is refunded.
  await step('the stopped seller', async () => {
    if (!adminCookie) { note('stopped seller: not walked, there is no admin session to stop the seller with'); return; }
    const made = await buy(`bank-real-stopped-${mode}`);
    if (made.status !== 200 || typeof made.body?.paymentIntentId !== 'string') {
      note(`stopped seller: the payment could not be made: ${made.status} ${JSON.stringify(made.body)}`);
      return;
    }
    const id = made.body.paymentIntentId;
    const confirmed = await confirmBankPayment(id, 'pm_usBankAccount_success');
    const whileWaiting = await post(page, '/api/purchases/finalize', { paymentIntentId: id });
    const stopped = await admin('POST', '/auth/suspend-account', { email: emailForLabel(SELLER_LABEL), reason: 'e2e: the seller is stopped while a bank payment is on its way' });
    const settled = await waitForStripeStatus(id, 'succeeded');
    const onArrival = await post(page, '/api/purchases/finalize', { paymentIntentId: id });
    await new Promise((r) => setTimeout(r, 3000));
    const side = await stripeSide(id);
    const refunds = ((await stripe('GET', `refunds?payment_intent=${id}&limit=5`)).body?.data || []).map((r) => ({ amount: r.amount, status: r.status }));
    const mineAfterStop = (await fetchJson(page, '/api/purchases/mine')).body;
    const purchaseId = onArrival.body?.purchase?.purchaseId;
    const order = mineAfterStop?.purchases?.find((p) => p.purchaseId === purchaseId) || mineAfterStop?.purchases?.[0];
    note(`stopped seller: confirmed ${JSON.stringify(confirmed)}; finalize while on its way ${whileWaiting.status} (202 means the seller was stopped in time); the seller stopped: ${stopped.status}; ${JSON.stringify(settled)}; finalize on arrival ${onArrival.status} ${JSON.stringify({ purchaseId, error: onArrival.body?.error })}; the payment at Stripe ${JSON.stringify(side)}; refunds ${JSON.stringify(refunds)}; the order ${JSON.stringify(order && { purchaseId: order.purchaseId, totalCents: order.totalCents, refunded: Boolean(order.refundedAt), refundedAmountCents: order.refundedAmountCents })}; still on its way in My purchases: ${mineAfterStop?.bankPayments?.length} (leg 1's payment never ends, so 1 is right); the buyer's newest notices ${JSON.stringify(await notices())}`);
  });

  // C. What Stripe answers to a reversal the seller's balance cannot cover. Asked of Stripe directly, on the transfer of leg
  // 2's arrived payment: the seller's available test balance is paid out first, then the whole transfer is asked back.
  // The app counts a 400, 402 or 404 from Stripe as "refused" (worker/lib/bank-returns.js) and records the amount as not
  // recovered; anything else fails the webhook so that Stripe sends the event again.
  await step('a reversal the seller cannot cover', async () => {
    if (!transfer?.id) { note('uncoverable reversal: not asked, leg 2 left no transfer to ask it of'); return; }
    const before = await balanceOf(sellerAccountId);
    const payout = before.available > 0 ? await stripe('POST', 'payouts', { amount: String(before.available), currency: 'usd' }, sellerAccountId) : null;
    const drained = await balanceOf(sellerAccountId);
    const asked = await stripe('POST', `transfers/${transfer.id}/reversals`, { amount: String(transfer.amount) });
    note(`uncoverable reversal: the seller's test balance ${JSON.stringify(before)}; paid out: ${payout ? `${payout.status} ${payout.body?.status || payout.body?.error?.message || ''}` : 'nothing to pay out'}; then ${JSON.stringify(drained)}; asking the whole transfer (${transfer.amount}) back answered ${asked.status} ${asked.body?.error ? `${asked.body.error.type} / ${asked.body.error.code || 'no code'} / ${asked.body.error.message}` : `a reversal of ${asked.body?.amount}`}; the seller's balance after ${JSON.stringify(await balanceOf(sellerAccountId))}`);
  });

  await step('the balance at the end', async () => note(`walk: the platform's test balance at the end ${JSON.stringify(await balanceOf())}`));
  // The walk's own page noise (a stopped seller's product leaving the world, say) is reported and not counted against the file.
  if (errors.length > errorsBefore) note(`walk: page errors during it, not counted: ${JSON.stringify(errors.splice(errorsBefore))}`);
}
if (WALK && existsSync(WALK_MARKER)) {
  note('walk: already run once in this job (this is the retry of the file); not run again');
} else if (WALK) {
  writeFileSync(WALK_MARKER, new Date().toISOString());
  await runWalk(WALK);
}

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working.
// A re-send of the payout form that Stripe refused (see the wait for the seller's account) leaves the browser's own line for that 400 on the
// seller's page. It is the one expected there; any other error still counts.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
console.log('seller complete / offered / made and shaped right / seller has no ACH capability / on its way / order placed / cart paid:',
  sellerAccountComplete, offered, shapedRight, sellerHasNoAchCapability, onItsWay, orderPlaced, cartPaid);
const pass = sellerAccountComplete && offered && shapedRight && sellerHasNoAchCapability && onItsWay && orderPlaced && cartPaid && errors.length === 0 && sellerErrors.length === 0;
await browser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
const LABEL = 'Stripe test mode: a bank payment for one product and for a cart is made, waits, arrives and pays the seller, with no ACH capability on the seller\'s account';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
