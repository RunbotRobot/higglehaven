// #5910: the seller payout rule against Stripe's TEST mode. With SELLER_PAYOUT_SCHEDULE_ENABLED on (this file's own throwaway server
// only; the live Worker's switch is not touched, and turning it on there is the owner's yes) a seller sells one product and takes a
// payout on request. The unit suites hold every branch and e2e/fake-stripe-payout.test.mjs walks the money against a fake that keeps
// the provider's books; what only Stripe itself can answer is asked here, through the app's real routes:
//   1. a new seller account is put on the MANUAL payout schedule when it is made (POST /v1/balance_settings as the account), read back
//      from Stripe, so nothing pays the seller out every day at the platform's cost;
//   2. a sale at $20.00 by bank sends the seller $19.40, which Stripe shows as the account's available balance, and no payout is made
//      by Stripe itself;
//   3. "take it now": the quote is the balance, the provider's charge ($2.30: $2.00 for the month's first payout to an account, $0.25
//      a payout, 0.25% of it) and what is sent ($17.10); confirming it takes the charge by reversing part of the seller's own Transfer
//      and then pays out the rest, and the account is left with exactly nothing;
//   4. what Stripe's books show for that reversal: the platform's balance transaction for it (its fee should be 0: the provider charges
//      nothing for a reversal) and the account's own lines for it and for the payout;
//   5. a second request in the same month is refused and Stripe is unchanged;
//   6. the old Cash out, which sent a balance at no charge to the seller, is refused while the rule is on.
//
// The daily job's free payout at the floor makes the same payout call and is walked on the fake only (this server has no cron route).
// The buyer pays with Stripe's test payment method whose money is available at once (`pm_card_bypassPending`): a payout can only send
// what is available, and a test card's money is otherwise pending for days.
//
// This only ever runs with the test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate) and refuses any other key;
// the seller is a Stripe Connect TEST account made with Stripe's documented test values, and its bank account is Stripe's test one.
// Skips (not fails) when the keys are not set, like the other real-Stripe files.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, goToMode } from './helpers.mjs';
import { cardTotalCents, sharesOfBankPrice } from '../shared/bank-price.js';
import { providerPayoutChargeCents } from '../worker/lib/provider-payout-charges.js';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: seller-payout-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. No payment or payout here can touch real money.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: seller-payout-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER_LABEL = 'SellerPayoutRealStripeSeller';
const BUYER_LABEL = 'SellerPayoutRealStripeBuyer';
const PRODUCT = { templateId: 'seller-payout-real-stripe-avatar', instanceId: 'seller-payout-real-stripe-instance', name: 'Seller Payout Real Stripe Avatar' };
const BANK_CENTS = 2000;
const CARD_CENTS = cardTotalCents(BANK_CENTS); // 2070
const SELLER_CENTS = sharesOfBankPrice(BANK_CENTS).sellerUnits / 1_000_000; // 1940
const CHARGE_CENTS = providerPayoutChargeCents(SELLER_CENTS, { firstThisMonth: true }); // 230
const SENT_CENTS = SELLER_CENTS - CHARGE_CENTS; // 1710

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [pathAndQuery, options]);
}
const post = (page, pathAndQuery, body) => fetchJson(page, pathAndQuery, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Stripe's own API, test mode, for the two things the app has no route for: confirming the payment with a test card (a person does
// this in the payment sheet) and reading what Stripe then holds. The key is never printed. `account` asks as one of the platform's
// own connected TEST accounts (the seller this file made).
async function stripe(method, pathAndQuery, params, account) {
  const res = await fetch(`https://api.stripe.com/v1/${pathAndQuery}`, {
    method,
    headers: { authorization: `Bearer ${SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded', ...(account ? { 'stripe-account': account } : {}) },
    body: params ? new URLSearchParams(params) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
// An account's USD balance in cents, the available and the pending part apart: a payout can only send what is available.
async function balanceOf(account) {
  const { body } = await stripe('GET', 'balance', undefined, account);
  const usd = (list) => (list || []).filter((b) => b.currency === 'usd').reduce((sum, b) => sum + b.amount, 0);
  return { available: usd(body?.available), pending: usd(body?.pending) };
}

// This machine's own D1, the one this file's wrangler dev serves (never a remote database: --local). The server has the same file
// open, so a read can find it busy: tried a few times.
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

// --- The seller: a verified account, a lándlet, one product, and a real Stripe Connect TEST account made through the app's own
// onboarding route with Stripe's documented instant-verification values (not a real person's). ---
const { browser: sellerBrowser, page: sellerPage, errors: sellerErrors } = await launchPage({ promptAnswer: SELLER_LABEL });
await signUpAndVerifyWithRealCard(sellerPage, SELLER_LABEL, '4242424242424242');
const config = (await fetchJson(sellerPage, '/api/basket-config')).body;
const closedBefore = (await fetchJson(sellerPage, '/api/sellers/me/payout-now')).body;
console.log('this file\'s server says the price model is on, and payouts on request are open (should be true, and not closed):', config?.bankPriceModel, JSON.stringify(closedBefore));
const switchesOn = config?.bankPriceModel === true && closedBefore?.closed !== true;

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
// An avatar: it ships nowhere, so the price is the whole of what is charged.
const made = await post(sellerPage, '/api/catalog', {
  templateId: PRODUCT.templateId, name: PRODUCT.name, category: 'avatar', color: '#557755', dimensions: { width: 1, depth: 1, height: 1 },
  priceTyped: 'bank', bankPriceCents: BANK_CENTS, sellerId: seller.sellerId,
});
const placed = await post(sellerPage, '/api/instances', { instanceId: PRODUCT.instanceId, landletId: landlet.landletId, templateId: PRODUCT.templateId, x: 0, y: 0 });
const productRight = made.status === 201 && placed.status === 201;
console.log('product made and placed (should be 201 201):', made.status, placed.status, productRight ? '' : JSON.stringify([made.body, placed.body]));

const stripeAccountInput = {
  individual: {
    firstName: 'Test', lastName: 'Seller', dobDay: 1, dobMonth: 1, dobYear: 1902, ssnLast4: '0000', idNumber: '000000000', phone: '+14155550100',
    addressLine1: 'address_full_match', addressCity: 'San Francisco', addressState: 'CA', addressPostalCode: '94105', addressCountry: 'US',
  },
  externalAccount: { currency: 'usd', routingNumber: '110000000', accountNumber: '000123456789' },
};
let stripeAccountResult = await post(sellerPage, '/api/sellers/me/stripe-account', stripeAccountInput);
// Waiting for Stripe's test mode to finish checking the new account, the two ways e2e/cart-avatar-real-stripe.test.mjs found it needs:
// each round reads the status, then re-sends the form unless Stripe has already refused a re-send.
let resendRefused = false;
for (let attempt = 0; attempt < 19 && stripeAccountResult.body?.status !== 'complete'; attempt++) {
  await sellerPage.waitForTimeout(resendRefused ? 6000 : 3000);
  const read = await fetchJson(sellerPage, '/api/sellers/me/stripe-account?refresh=1');
  if (read.status === 200 && read.body?.status === 'complete') { stripeAccountResult = read; break; }
  if (!resendRefused) {
    const resent = await fetchJson(sellerPage, '/api/sellers/me/stripe-account', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(stripeAccountInput) });
    if (resent.status === 200) stripeAccountResult = resent;
    else if (resent.status === 400) resendRefused = true;
  }
}
const sellerAccountComplete = stripeAccountResult.body?.status === 'complete';
console.log('seller\'s Stripe test account is complete (should be true):', sellerAccountComplete, resendRefused ? '(Stripe refused a re-send of the form)' : '');
const [sellerRow] = localSql(`SELECT s.seller_id AS seller, s.stripe_account_id AS id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${emailForLabel(SELLER_LABEL)}'`);
const sellerAccountId = sellerRow?.id ?? null;
if (!sellerAccountId) {
  console.log('FAIL: Stripe test mode: the seller has no payout account, so nothing after it can be checked');
  await sellerBrowser.close();
  process.exit(1);
}

// 1. The account's payout schedule, read back from Stripe: the app set it to manual when it made the account.
const settings = await stripe('GET', 'balance_settings', undefined, sellerAccountId);
const schedule = settings.body?.payments?.payouts?.schedule ?? null;
console.log('the new account\'s payout schedule at Stripe (should be 200 and manual):', settings.status, JSON.stringify(schedule), settings.status === 200 ? '' : JSON.stringify(settings.body?.error?.message ?? null));
const scheduleManual = settings.status === 200 && schedule?.interval === 'manual';

// --- The buyer: a verified account. Buy is asked of the app's real route from this signed-in page. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');

// 2. Buy by card: one charge on the platform, one Transfer of the seller's 97% of the bank price, available in the seller's account.
const started = await post(page, `/api/instances/${PRODUCT.instanceId}/purchase`, { quantity: 1, paymentMethod: 'card', idempotencyKey: 'seller-payout-real-1' });
console.log(`Buy by card (should be 200, ${CARD_CENTS} to charge):`, started.status, JSON.stringify({ chargeCents: started.body?.chargeCents, error: started.body?.error, code: started.body?.code }));
const intentId = typeof started.body?.paymentIntentId === 'string' ? started.body.paymentIntentId : null;
if (started.status !== 200 || !intentId) {
  console.log('FAIL: Stripe test mode: the product could not be bought, so nothing after it can be checked');
  await browser.close();
  await sellerBrowser.close();
  process.exit(1);
}
const confirmed = await stripe('POST', `payment_intents/${intentId}/confirm`, { payment_method: 'pm_card_bypassPending', return_url: 'https://example.com/' });
let finalized = await post(page, '/api/purchases/finalize', { paymentIntentId: intentId });
const group = started.body.basketOrderId;
const transfersNow = async () => (group ? (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(group)}&limit=10`)).body?.data || [] : []);
let transfers = await transfersNow();
// The seller's Transfer is made by the app when the order is finalized; asking again is what the cron does if Stripe was not ready.
for (let attempt = 0; attempt < 6 && transfers.length === 0; attempt++) {
  await sleep(5000);
  finalized = await post(page, '/api/purchases/finalize', { paymentIntentId: intentId });
  transfers = await transfersNow();
}
const sale = transfers[0] || null;
// The money has to be AVAILABLE in the seller's account before a payout can send it. Read until it is, and say how long it took.
let sellerHolds = await balanceOf(sellerAccountId);
let waitedMs = 0;
for (let attempt = 0; attempt < 24 && sellerHolds.available < SELLER_CENTS; attempt++) {
  await sleep(5000);
  waitedMs += 5000;
  sellerHolds = await balanceOf(sellerAccountId);
}
const stripesOwnPayouts = (await stripe('GET', 'payouts?limit=10', undefined, sellerAccountId)).body?.data || [];
console.log('confirmed and finalized (should be succeeded, 200):', confirmed.body?.status, confirmed.body?.error?.message || '', finalized.status,
  '| transfers:', JSON.stringify(transfers.map((t) => ({ amount: t.amount, toTheSeller: t.destination === sellerAccountId, fromTheCharge: Boolean(t.source_transaction) }))), `(should be one of ${SELLER_CENTS})`,
  `| the seller's balance at Stripe after ${waitedMs} ms: ${JSON.stringify(sellerHolds)} (should be ${SELLER_CENTS} available)`,
  '| payouts Stripe has made to the account by itself (should be none):', stripesOwnPayouts.length);
const soldRight = confirmed.body?.status === 'succeeded' && [200, 201].includes(finalized.status)
  && transfers.length === 1 && sale.destination === sellerAccountId && sale.amount === SELLER_CENTS
  && sellerHolds.available === SELLER_CENTS && sellerHolds.pending === 0 && stripesOwnPayouts.length === 0;

// 3. Take it now. The quote first, as the Payouts screen reads it; then a charge the seller did not see is refused; then the payout.
const quote = (await fetchJson(sellerPage, '/api/sellers/me/payout-now')).body || {};
console.log(`the quote (should be the balance ${SELLER_CENTS}, the provider's charge ${CHARGE_CENTS}, ${SENT_CENTS} sent):`, JSON.stringify(quote));
const quoteRight = quote.available === true && quote.balanceCents === SELLER_CENTS && quote.chargeCents === CHARGE_CENTS && quote.sendCents === SENT_CENTS;
// The old Cash out (POST /api/sellers/me/payouts) would send the whole balance at no charge to the seller and at the platform's cost: with
// the rule on it is refused, and the Payouts screen is told the balance Stripe holds for the seller.
const oldCashOut = await post(sellerPage, '/api/sellers/me/payouts', {});
const summary = (await fetchJson(sellerPage, '/api/sellers/me/payouts')).body || {};
console.log(`the old Cash out (should be 409 with the rule), and what Payouts is told (should be ${SELLER_CENTS} available, 0 pending):`, oldCashOut.status, oldCashOut.body?.error || '', JSON.stringify(summary.payoutRule ?? null));
const oldCashOutClosed = oldCashOut.status === 409 && /paid out once a month, free/.test(oldCashOut.body?.error || '')
  && summary.payoutRule?.balance?.availableCents === SELLER_CENTS && summary.payoutRule.balance.pendingCents === 0;
const wrong = await post(sellerPage, '/api/sellers/me/payout-now', { expectedChargeCents: CHARGE_CENTS + 1 });
const afterWrong = { reversed: sale ? (await stripe('GET', `transfers/${sale.id}`)).body?.amount_reversed : null, payouts: ((await stripe('GET', 'payouts?limit=10', undefined, sellerAccountId)).body?.data || []).length };
console.log('a charge the seller did not see (should be 409, and after it and the old Cash out Stripe is unchanged: 0 reversed, 0 payouts):', wrong.status, JSON.stringify(afterWrong));
const wrongRefused = wrong.status === 409 && oldCashOutClosed && afterWrong.reversed === 0 && afterWrong.payouts === 0;

const platformBefore = await balanceOf();
const took = await post(sellerPage, '/api/sellers/me/payout-now', { expectedChargeCents: CHARGE_CENTS });
console.log(`the payout taken (should be 200, ${SENT_CENTS} sent, ${CHARGE_CENTS} charged):`, took.status, JSON.stringify(took.body));
const tookRight = took.status === 200 && took.body?.sentCents === SENT_CENTS && took.body?.chargeCents === CHARGE_CENTS;

// 4. What Stripe holds now. The reversal with the platform's own balance transaction for it; the payout; the account's balance and
// its own lines; the platform's balance against before the payout.
const reversals = sale ? (await stripe('GET', `transfers/${sale.id}/reversals?limit=10&expand[]=data.balance_transaction`)).body?.data || [] : [];
const transferNow = sale ? (await stripe('GET', `transfers/${sale.id}`)).body || {} : {};
const payouts = (await stripe('GET', 'payouts?limit=10', undefined, sellerAccountId)).body?.data || [];
const sellerAfter = await balanceOf(sellerAccountId);
const sellerLines = ((await stripe('GET', 'balance_transactions?limit=20', undefined, sellerAccountId)).body?.data || []).map((t) => ({ type: t.type, amount: t.amount, fee: t.fee, net: t.net, status: t.status }));
const platformAfter = await balanceOf();
const reversalLine = reversals[0]?.balance_transaction && typeof reversals[0].balance_transaction === 'object' ? reversals[0].balance_transaction : null;
console.log('at Stripe after the payout:', JSON.stringify({
  transfer: { amount: transferNow.amount, reversed: transferNow.amount_reversed },
  reversals: reversals.map((r) => ({ amount: r.amount, run: r.metadata?.payoutRun ?? null, entry: r.metadata?.payoutEntry ?? null })),
  payouts: payouts.map((p) => ({ amount: p.amount, status: p.status, automatic: p.automatic, run: p.metadata?.run_id ?? null })),
  sellerBalance: sellerAfter,
}), `| should be: one reversal of ${CHARGE_CENTS}, one payout of ${SENT_CENTS} that Stripe did not make by itself, and a balance of nothing`);
console.log(`NOTE: the platform's balance transaction for the reversal: ${JSON.stringify(reversalLine && { type: reversalLine.type, amount: reversalLine.amount, fee: reversalLine.fee, net: reversalLine.net, status: reversalLine.status })} (the fee should be 0 and the net ${CHARGE_CENTS})`);
console.log(`NOTE: the seller account's own lines at Stripe, newest first: ${JSON.stringify(sellerLines)}`);
console.log(`NOTE: the platform's test balance (available/pending) before the payout ${platformBefore.available}/${platformBefore.pending}, after it ${platformAfter.available}/${platformAfter.pending} (other runs share this account, so the difference is only a guide; the reversal should have added ${CHARGE_CENTS})`);
const reversalRight = reversals.length === 1 && reversals[0].amount === CHARGE_CENTS && /paid$/.test(reversals[0].metadata?.payoutRun || '') && transferNow.amount_reversed === CHARGE_CENTS;
const reversalFree = reversalLine !== null && reversalLine.fee === 0 && reversalLine.amount === CHARGE_CENTS && reversalLine.net === CHARGE_CENTS;
const payoutRight = payouts.length === 1 && payouts[0].amount === SENT_CENTS && payouts[0].automatic === false && !['failed', 'canceled'].includes(payouts[0].status)
  && /paid$/.test(payouts[0].metadata?.run_id || '');
const nothingLeft = sellerAfter.available === 0 && sellerAfter.pending === 0;
// The account's own books: nothing on them carries a fee, the charge is one line of its amount taken, the payout one line of what was sent.
const sellerBooksRight = sellerLines.length >= 3 && sellerLines.every((t) => t.fee === 0)
  && sellerLines.some((t) => t.amount === -CHARGE_CENTS) && sellerLines.some((t) => t.type === 'payout' && t.amount === -SENT_CENTS)
  && sellerLines.reduce((sum, t) => sum + t.net, 0) === 0;
const [run] = localSql(`SELECT kind, state, amount_cents, provider_charge_cents, fee_taken_cents, stripe_payout_id FROM seller_payout_runs WHERE seller_id = '${sellerRow.seller}'`);
console.log(`the app's own record of the run (should be paid, sent, ${SENT_CENTS}, ${CHARGE_CENTS} charged and taken, the payout's id):`, JSON.stringify(run ?? null));
const recordRight = run?.kind === 'paid' && run.state === 'sent' && run.amount_cents === SENT_CENTS && run.provider_charge_cents === CHARGE_CENTS && run.fee_taken_cents === CHARGE_CENTS
  && run.stripe_payout_id === payouts[0]?.id;

// 5. Asked again in the same month, it is refused and nothing more moves at Stripe.
const again = await post(sellerPage, '/api/sellers/me/payout-now', { expectedChargeCents: CHARGE_CENTS });
const payoutsAgain = (await stripe('GET', 'payouts?limit=10', undefined, sellerAccountId)).body?.data || [];
const transferAgain = sale ? (await stripe('GET', `transfers/${sale.id}`)).body || {} : {};
console.log('a second request the same month (should be 409, and Stripe unchanged):', again.status, JSON.stringify({ payouts: payoutsAgain.length, reversed: transferAgain.amount_reversed }), again.body?.error || '');
const refusedSecondTime = again.status === 409 && payoutsAgain.length === 1 && transferAgain.amount_reversed === CHARGE_CENTS;

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working. A re-send
// of the payout form that Stripe refused leaves the browser's own line for that 400 on the seller's page, and each refusal this file
// asks for on purpose leaves one for its 409. Any other error counts.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
const dropOne = (list, status) => { const at = list.findIndex((e) => new RegExp(`Failed to load resource: the server responded with a status of ${status}`).test(e)); if (at >= 0) list.splice(at, 1); };
if (oldCashOut.status === 409) dropOne(sellerErrors, 409);
if (wrong.status === 409) dropOne(sellerErrors, 409);
if (again.status === 409) dropOne(sellerErrors, 409);
console.log('switches on / product right / seller complete / schedule manual / sold right / quote right / wrong charge refused / took right / reversal right / reversal free / payout right / nothing left / seller books right / record right / refused a second time:',
  switchesOn, productRight, sellerAccountComplete, scheduleManual, soldRight, quoteRight, wrongRefused, tookRight, reversalRight, reversalFree, payoutRight, nothingLeft, sellerBooksRight, recordRight, refusedSecondTime);
const pass = switchesOn && productRight && sellerAccountComplete && scheduleManual && soldRight && quoteRight && wrongRefused && tookRight && reversalRight && reversalFree && payoutRight
  && nothingLeft && sellerBooksRight && recordRight && refusedSecondTime && errors.length === 0 && sellerErrors.length === 0;
await browser.close();
await sellerBrowser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
const LABEL = 'Stripe test mode: a new seller account is on the manual payout schedule, and a payout on request takes the provider\'s $2.30 by a reversal that costs nothing, pays out the other $17.10 and leaves the account with nothing';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
