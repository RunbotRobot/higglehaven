// #5924 (leaf 5, #5994): a seller spends their earnings on higglehaven, against Stripe's TEST mode. With SELLER_SPEND_EARNINGS_ENABLED on
// (this file's own throwaway server only; the live Worker's switch is not touched, and switching it on there is the owner's) one seller
// buys another seller's $20.00 product from their own earnings. The unit suite and the faked walk (e2e/fake-stripe-earnings.test.mjs)
// hold the arithmetic and the app's side; this asks Stripe itself the things only it can answer, through the app's real routes:
//   1. an account debit (POST /v1/charges with the buyer's connected account as `source`) is accepted for an account made by our own
//      onboarding, and comes back paid at once;
//   2. it can be found again by the order's id as its transfer group, which is how an order whose answer was lost is settled;
//   3. the debited money can be sent on at once: the product's seller gets their $19.40 by a Transfer made from the platform's balance;
//   4. the buyer's balance at Stripe falls by exactly $20.00, and Stripe's own lines for the debit are printed (its fee, if test mode
//      shows one);
//   5. the seller's refund puts $19.80 back into the buyer's balance by one Transfer and takes the seller's $19.40 back by a reversal,
//      with no refund of the debit.
// One more answer is only printed, as a NOTE: whether Stripe takes a debit of one cent (it did on 2026-12-29).
//
// A debit LARGER than the balance: on 2026-12-29 Stripe's test mode accepted one of $99,999.00 outright (HTTP 200, succeeded), leaving
// the test account far below zero and taking its 1.5% from the platform's shared test balance, which other files' Transfers draw on.
// So the provider does not refuse a debit the balance cannot cover, and the app reads the balance again after every debit and gives an
// overdrawing one back (#6016). This file now asks only what that check rests on, with $2.00 over the balance, and puts it back:
//   6. a debit of $2.00 more than the balance goes through, the balance then reads -$2.00, and a Transfer back makes it whole.
//
// The buyer's earnings are put there by this file: a Transfer from the platform's test balance to the buyer's own connected TEST
// account, after a top-up with Stripe's test payment method whose money is available at once (as e2e/held-sale-real-stripe.test.mjs
// does, and for the same reason: a Transfer with no source charge draws on the available balance).
//
// This only ever runs with the test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate) and refuses any other key.
// Skips (not fails) when they are not set, like the other real-Stripe files.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, goToMode } from './helpers.mjs';
import { EARNINGS_CONSENT_VERSION } from '../shared/spend-earnings-copy.js';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: earnings-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. Nothing here can touch real money.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: earnings-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER_LABEL = 'EarningsRealStripeSeller';
const BUYER_LABEL = 'EarningsRealStripeBuyer';
const PRODUCT = { templateId: 'earnings-real-stripe-avatar', instanceId: 'earnings-real-stripe-instance', name: 'Earnings Real Stripe Avatar' };
const BANK_CENTS = 2000;
const SELLER_CENTS = 1940; // 97% of the bank price
const EARNED_CENTS = 3000; // what the buyer has to spend
const REFUND_CENTS = 1980; // 99% of the bank price
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [pathAndQuery, options]);
}
const post = (page, pathAndQuery, body) => fetchJson(page, pathAndQuery, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// Stripe's own API, test mode, for what the app has no route for: putting test earnings in the buyer's account and reading what Stripe
// then holds. The key is never printed. `account` asks as one of the platform's own connected TEST accounts (the two this file made),
// for its balance only.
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


// A Stripe Connect TEST account made through the app's own onboarding route with Stripe's documented instant-verification values (not
// a real person's), waited for the two ways e2e/cart-avatar-real-stripe.test.mjs found it needs. Answers the account's id, or null.
async function setUpPayouts(page, errorsOfPage, label) {
  const input = {
    individual: {
      firstName: 'Test', lastName: 'Seller', dobDay: 1, dobMonth: 1, dobYear: 1902, ssnLast4: '0000', idNumber: '000000000', phone: '+14155550100',
      addressLine1: 'address_full_match', addressCity: 'San Francisco', addressState: 'CA', addressPostalCode: '94105', addressCountry: 'US',
    },
    externalAccount: { currency: 'usd', routingNumber: '110000000', accountNumber: '000123456789' },
  };
  let result = await post(page, '/api/sellers/me/stripe-account', input);
  let resendRefused = false;
  for (let attempt = 0; attempt < 19 && result.body?.status !== 'complete'; attempt++) {
    await page.waitForTimeout(resendRefused ? 6000 : 3000);
    const read = await fetchJson(page, '/api/sellers/me/stripe-account?refresh=1');
    if (read.status === 200 && read.body?.status === 'complete') { result = read; break; }
    if (!resendRefused) {
      const resent = await post(page, '/api/sellers/me/stripe-account', input);
      if (resent.status === 200) result = resent;
      else if (resent.status === 400) resendRefused = true;
    }
  }
  // A re-send of the payout form that Stripe refused leaves the browser's own line for that 400 on the page.
  if (resendRefused) errorsOfPage.splice(0, errorsOfPage.length, ...errorsOfPage.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
  const complete = result.body?.status === 'complete';
  const id = localSql(`SELECT s.stripe_account_id AS id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${emailForLabel(label)}'`)[0]?.id ?? null;
  console.log(`${label}'s Stripe test account is complete (should be true):`, complete, resendRefused ? '(Stripe refused a re-send of the form)' : '');
  return complete ? id : null;
}

// --- The seller: a verified account, a lándlet, one product at $20.00 by bank, and a payout account. ---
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
// An avatar: it ships nowhere, so the price is the whole of what is charged and no address is asked.
const made = await post(sellerPage, '/api/catalog', {
  templateId: PRODUCT.templateId, name: PRODUCT.name, category: 'avatar', color: '#557755', dimensions: { width: 1, depth: 1, height: 1 },
  priceTyped: 'bank', bankPriceCents: BANK_CENTS, sellerId: seller.sellerId,
});
const placed = await post(sellerPage, '/api/instances', { instanceId: PRODUCT.instanceId, landletId: landlet.landletId, templateId: PRODUCT.templateId, x: 0, y: 0 });
const productRight = made.status === 201 && placed.status === 201;
console.log('product made and placed (should be 201 201):', made.status, placed.status, productRight ? '' : JSON.stringify([made.body, placed.body]));
const sellerAccountId = await setUpPayouts(sellerPage, sellerErrors, SELLER_LABEL);

// --- The buyer: a verified account that is a seller too, with a payout account of their own. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');
await fetchJson(page, '/api/builders/me');
await fetchJson(page, '/api/sellers/me');
const buyerAccountId = await setUpPayouts(page, errors, BUYER_LABEL);
if (!sellerAccountId || !buyerAccountId) {
  console.log('FAIL: Stripe test mode: a payout account could not be set up, so nothing after it can be checked');
  await browser.close();
  await sellerBrowser.close();
  process.exit(1);
}

// --- The buyer's earnings: $30.00 sent to their own account from the platform's test balance, which is topped up first by what is short
// (the sizing of e2e/held-sale-real-stripe.test.mjs, #5920: a Transfer with no source charge draws on the card part of the available
// balance, less what pending owes). The same balance has to cover the refund's Transfer later. ---
const TRANSFER_ROOM_CENTS = EARNED_CENTS + REFUND_CENTS + SELLER_CENTS + 3600; // the seller's Transfer too, so the walk does not rest on the debit's money being available at once (that answer is printed below)
const usdRows = (list) => (list || []).filter((b) => b.currency === 'usd');
const partOf = (rows, type) => rows.reduce((sum, b) => sum + (b.source_types && Number.isInteger(b.source_types[type]) ? b.source_types[type] : (b.source_types ? 0 : b.amount)), 0);
async function balanceBySource() {
  const { body } = await stripe('GET', 'balance');
  const available = usdRows(body?.available); const pending = usdRows(body?.pending);
  const all = (rows) => rows.reduce((sum, b) => sum + b.amount, 0);
  return { available: all(available), pending: all(pending), cardAvailable: partOf(available, 'card'), cardPending: partOf(pending, 'card') };
}
const transferCover = (b) => Math.min(b.available + Math.min(0, b.pending), b.cardAvailable + Math.min(0, b.cardPending));
// The test balance is shared: other files' walks, in other shards of the same run, draw on it between this file's read and its Transfer
// (one of this file's first three runs was refused that way, topped up to exactly what it needed). So the top-up leaves $500.00 of room
// over what this walk needs, and a Transfer refused for want of balance is tried again after a second, larger look.
const HEADROOM_CENTS = 50000;
async function topUpTo(roomCents, why) {
  const before = await balanceBySource();
  const shortCents = Math.max(0, roomCents - transferCover(before));
  if (shortCents === 0) { console.log(`NOTE: the platform's test balance by source ${JSON.stringify(before)}; nothing is short (${why})`); return; }
  const topUpCents = Math.min(900000, Math.max(2000, Math.ceil((shortCents + 30) / 0.971)));
  const topUp = await stripe('POST', 'payment_intents', {
    amount: String(topUpCents), currency: 'usd', payment_method: 'pm_card_bypassPending', confirm: 'true',
    'automatic_payment_methods[enabled]': 'true', 'automatic_payment_methods[allow_redirects]': 'never', description: 'e2e earnings: test balance top-up',
  });
  console.log(`NOTE: the platform's test balance by source before the top-up ${JSON.stringify(before)}; short by ${shortCents}, so the top-up is ${topUpCents} (${topUp.body?.status} ${topUp.body?.error?.message || ''}; ${why})`);
}
await topUpTo(TRANSFER_ROOM_CENTS + HEADROOM_CENTS, 'before the walk');
const sendEarnings = () => stripe('POST', 'transfers', { amount: String(EARNED_CENTS), currency: 'usd', destination: buyerAccountId, description: 'e2e earnings: the buyer\'s earnings' });
let funded = await sendEarnings();
for (let attempt = 0; attempt < 3 && funded.status === 400 && /insufficient/i.test(funded.body?.error?.message || ''); attempt++) {
  await sleep(4000);
  await topUpTo(TRANSFER_ROOM_CENTS + HEADROOM_CENTS * (attempt + 2), 'the Transfer was refused for want of balance');
  funded = await sendEarnings();
}
let buyerHolds = await balanceOf(buyerAccountId);
for (let attempt = 0; attempt < 18 && buyerHolds.available < EARNED_CENTS; attempt++) { await sleep(5000); buyerHolds = await balanceOf(buyerAccountId); }
console.log(`the buyer's earnings are in their own account (should be a Transfer made, and ${EARNED_CENTS} available):`, funded.status, funded.body?.error?.message || '', JSON.stringify(buyerHolds));
const earned = funded.status === 200 && buyerHolds.available === EARNED_CENTS;

// 1. What the app offers, the agreement, and the payment, through its real routes.
const closedBefore = (await fetchJson(page, '/api/sellers/me/spend-earnings')).body || {};
const added = await post(page, '/api/basket', { instanceId: PRODUCT.instanceId, quantity: 1 });
const ways = await post(page, '/api/basket/pay-ways', {});
console.log('what can be spent, and the offer (should be available with 3000 to spend; offered, 2000, the agreement needed):', JSON.stringify(closedBefore), added.status, ways.status, JSON.stringify(ways.body?.earnings ?? null));
const offered = closedBefore.available === true && closedBefore.spendableCents === EARNED_CENTS && [200, 201].includes(added.status)
  && ways.body?.earnings?.offered === true && ways.body.earnings.totalCents === BANK_CENTS && ways.body.earnings.spendableCents === EARNED_CENTS && ways.body.earnings.consentNeeded === true;
const unagreed = await post(page, '/api/basket/checkout', { paymentMethod: 'earnings' });
const agreed = await post(page, '/api/sellers/me/spend-earnings', { agree: true, version: EARNINGS_CONSENT_VERSION });
console.log('paying before agreeing (should be 409 earnings_consent_needed), then agreeing (should be 200):', unagreed.status, unagreed.body?.code, agreed.status);
const consentRight = unagreed.status === 409 && unagreed.body?.code === 'earnings_consent_needed' && agreed.status === 200;
const paid = await post(page, '/api/basket/checkout', { paymentMethod: 'earnings' });
const group = paid.body?.basketOrderId ?? null;
console.log('the cart paid from earnings (should be 200, paid from earnings, 2000):', paid.status, JSON.stringify({ paidFromEarnings: paid.body?.paidFromEarnings, totalCents: paid.body?.totalCents, code: paid.body?.code, error: paid.body?.error }));
if (paid.status !== 200 || !group) {
  console.log('FAIL: Stripe test mode: the cart could not be paid from earnings, so nothing after it can be checked');
  await browser.close();
  await sellerBrowser.close();
  process.exit(1);
}
const paidRight = paid.body.paidFromEarnings === true && paid.body.totalCents === BANK_CENTS && paid.body.requiresPayment === false;

// 2. The debit at Stripe, found the way the app finds one whose answer was lost: by the order's id as its transfer group.
const found = (await stripe('GET', `charges?transfer_group=${encodeURIComponent(group)}&limit=10`)).body?.data || [];
const debit = found.find((c) => c.metadata?.basketOrderId === group) || null;
const debitFull = debit ? (await stripe('GET', `charges/${debit.id}?expand[]=balance_transaction`)).body || {} : {};
const line = debitFull.balance_transaction && typeof debitFull.balance_transaction === 'object' ? debitFull.balance_transaction : null;
console.log('the debit found by its transfer group (should be one, 2000, succeeded, from the buyer\'s account):', found.length,
  JSON.stringify(debit && { kind: String(debit.id).slice(0, 3), amount: debit.amount, status: debit.status, paid: debit.paid, fromTheBuyer: (debit.source?.id ?? debit.source) === buyerAccountId, paidFrom: debit.metadata?.paidFrom ?? null }));
console.log(`NOTE: Stripe's own line for the debit on the platform: ${JSON.stringify(line && { type: line.type, amount: line.amount, fee: line.fee, net: line.net, status: line.status, availableAtOnce: line.available_on <= line.created + 60 })} (test mode may show no fee; the published charge is 1.5% of the debit, 30 cents here)`);
const debitRight = found.length === 1 && debit?.amount === BANK_CENTS && (debit.status === 'succeeded' || debit.paid === true) && debit.metadata?.paidFrom === 'earnings';

// 3. Who holds what now: the buyer $10.00, the product's seller their $19.40 by a Transfer from the platform's balance.
const transfers = (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(group)}&limit=10`)).body?.data || [];
let transfersNow = transfers;
for (let attempt = 0; attempt < 6 && transfersNow.length === 0; attempt++) {
  await sleep(5000);
  transfersNow = (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(group)}&limit=10`)).body?.data || [];
}
const sale = transfersNow.find((t) => t.destination === sellerAccountId) || null;
const buyerAfter = await balanceOf(buyerAccountId);
const sellerAfter = await balanceOf(sellerAccountId);
const [order] = localSql(`SELECT status, payment_method, total_cents, earnings_account_id, payment_intent_id FROM basket_orders WHERE basket_order_id = '${group}'`);
const [purchase] = localSql(`SELECT purchase_id, total_cents, commission_cents, payment_method, stripe_transfer_id FROM purchases WHERE basket_order_id = '${group}'`);
console.log('after the payment:', JSON.stringify({
  buyer: buyerAfter, seller: sellerAfter, transfers: transfersNow.map((t) => ({ amount: t.amount, toTheSeller: t.destination === sellerAccountId, fromACharge: Boolean(t.source_transaction) })),
  order: order && { status: order.status, method: order.payment_method, total: order.total_cents, namesTheAccount: order.earnings_account_id === buyerAccountId, namesTheDebit: order.payment_intent_id === debit?.id },
  line: purchase && { total: purchase.total_cents, commission: purchase.commission_cents, hasItsTransfer: purchase.stripe_transfer_id === sale?.id },
}), `| should be: the buyer ${EARNED_CENTS - BANK_CENTS} available, one Transfer of ${SELLER_CENTS} to the seller with no source charge, the order paid and naming the account and the debit`);
const booksRight = buyerAfter.available === EARNED_CENTS - BANK_CENTS && transfersNow.length === 1 && sale?.amount === SELLER_CENTS && !sale.source_transaction
  && sellerAfter.available + sellerAfter.pending === SELLER_CENTS
  && order?.status === 'paid' && order.payment_method === 'bank' && order.total_cents === BANK_CENTS && order.earnings_account_id === buyerAccountId && order.payment_intent_id === debit?.id
  && purchase?.total_cents === BANK_CENTS && purchase.commission_cents === BANK_CENTS - SELLER_CENTS && purchase.stripe_transfer_id === sale.id;

// 4. The seller refunds it: 99% of the price back into the buyer's own balance by a Transfer, the seller's share back by a reversal,
// and no refund of the debit itself.
const refunded = purchase ? await post(sellerPage, `/api/purchases/${purchase.purchase_id}/refund`, {}) : { status: 0, body: null };
const toBuyer = ((await stripe('GET', `transfers?destination=${encodeURIComponent(buyerAccountId)}&limit=10`)).body?.data || []).map((t) => t.amount).sort((a, b) => a - b);
const saleNow = sale ? (await stripe('GET', `transfers/${sale.id}`)).body || {} : {};
const debitRefunds = debit ? (await stripe('GET', `refunds?charge=${debit.id}&limit=10`)).body?.data || [] : [];
const buyerRefunded = await balanceOf(buyerAccountId);
console.log('the refund (should be 200):', refunded.status, refunded.body?.error || '', '| at Stripe:', JSON.stringify({ transfersToTheBuyer: toBuyer, sellersTransfer: { amount: saleNow.amount, reversed: saleNow.amount_reversed }, refundsOfTheDebit: debitRefunds.length, buyer: buyerRefunded }),
  `| should be: Transfers to the buyer of ${REFUND_CENTS} and ${EARNED_CENTS}, ${SELLER_CENTS} reversed, no refund of the debit, the buyer holding ${EARNED_CENTS - BANK_CENTS + REFUND_CENTS}`);
const refundRight = refunded.status === 200 && Boolean(refunded.body?.purchase?.refundedAt)
  && JSON.stringify(toBuyer) === JSON.stringify([REFUND_CENTS, EARNED_CENTS]) && saleNow.amount_reversed === SELLER_CENTS && debitRefunds.length === 0
  && buyerRefunded.available + buyerRefunded.pending === EARNED_CENTS - BANK_CENTS + REFUND_CENTS;

// 5. What the app's check after a debit rests on (#6016), asked of Stripe by this file's own calls on the buyer's TEST account: a debit of
// $2.00 more than the balance goes through, the balance then READS below zero in the field the app reads (available), and a Transfer of
// the same amount back makes it what it was. This is the one small debit past the balance this file makes; it costs the shared test
// balance 1.5% of about $32.
const heldBefore = buyerRefunded.available;
const overAmount = heldBefore + 200;
const over = await stripe('POST', 'charges', { amount: String(overAmount), currency: 'usd', source: buyerAccountId, description: 'e2e earnings: a debit of $2.00 more than the balance' });
let heldBelow = await balanceOf(buyerAccountId);
for (let attempt = 0; attempt < 6 && over.status === 200 && heldBelow.available !== -200; attempt++) { await sleep(3000); heldBelow = await balanceOf(buyerAccountId); }
const back = over.status === 200
  ? await stripe('POST', 'transfers', { amount: String(overAmount), currency: 'usd', destination: buyerAccountId, description: 'e2e earnings: the debit given back', 'metadata[undoesDebit]': over.body?.id || '' })
  : { status: 0, body: null };
let heldAgain = await balanceOf(buyerAccountId);
for (let attempt = 0; attempt < 6 && back.status === 200 && heldAgain.available !== heldBefore; attempt++) { await sleep(3000); heldAgain = await balanceOf(buyerAccountId); }
console.log(`a debit of ${overAmount} from a balance of ${heldBefore}, then given back (should be 200 succeeded, then -200 available, then 200 and ${heldBefore} available again):`,
  over.status, over.body?.status ?? over.body?.error?.message, JSON.stringify(heldBelow), back.status, back.body?.error?.message || '', JSON.stringify(heldAgain));
const overdraftRight = over.status === 200 && (over.body?.status === 'succeeded' || over.body?.paid === true) && heldBelow.available === -200 && back.status === 200 && heldAgain.available === heldBefore;

// One answer the app never asks for in the ordinary course (a bank payment's minimum is applied before any debit), printed for the issue;
// it decides no pass or fail. This file's own call, on the buyer's TEST account, which holds far more than a cent.
const oneCent = await stripe('POST', 'charges', { amount: '1', currency: 'usd', source: buyerAccountId, description: 'e2e earnings: a debit of one cent' });
console.log(`NOTE: Stripe's answer to a debit of one cent: HTTP ${oneCent.status} ${JSON.stringify(oneCent.body?.error ? { type: oneCent.body.error.type, code: oneCent.body.error.code ?? null, message: oneCent.body.error.message } : { status: oneCent.body?.status, amount: oneCent.body?.amount })}`);

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working. The refusal
// this file asks for on purpose (paying before agreeing) leaves the browser's own line for its 409. Any other error counts.
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
if (unagreed.status === 409) { const at = errors.findIndex((e) => /Failed to load resource: the server responded with a status of 409/.test(e)); if (at >= 0) errors.splice(at, 1); }
console.log('product right / earned / offered / consent right / paid right / debit right / books right / refund right / overdraft right:',
  productRight, earned, offered, consentRight, paidRight, debitRight, booksRight, refundRight, overdraftRight);
const pass = productRight && earned && offered && consentRight && paidRight && debitRight && booksRight && refundRight && overdraftRight && errors.length === 0 && sellerErrors.length === 0;
await browser.close();
await sellerBrowser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
const LABEL = 'Stripe test mode: a seller pays $20.00 from their earnings by one account debit that is found by its order, the product\'s seller is sent $19.40 from it at once, and the refund puts $19.80 back into the buyer\'s balance';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
