// #5272: a held sale against Stripe's TEST mode. With HELD_SALES_ENABLED on (this file's own throwaway server only; the live Worker's
// switch is not touched) a seller who has not set up payouts sells one product. Everything else about held sales is proved against a
// mock or the local fake; this file asks Stripe itself what it holds, through the app's real routes:
//   1. Buy from a seller with no payout account: one charge on the platform, no destination and no fee, marked held; the seller's part
//      is a row in the held ledger and nothing is transferred;
//   2. the seller then sets up payouts (a Stripe Connect TEST account made with Stripe's documented test values); when the app reads the
//      account as complete it pays the held sale with one late Transfer in the sale's own group, with no source charge;
//   3. the seller's refund sends the buyer 99% of the price from the charge and pulls the seller's part back out of that Transfer.
//
// The late Transfer is made from the platform's AVAILABLE balance (it is made long after the charge, so it does not lean on
// `source_transaction`). A test card's money is pending for days, so the buyer pays with Stripe's test payment method whose money is
// available at once (`pm_card_bypassPending`); the platform's balance before and after is printed in a NOTE, because a real
// platform balance short of the held amount is exactly what makes a late Transfer wait.
//
// This only ever runs with the test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate) and refuses any other key.
// Skips (not fails) when they are not set, like the other real-Stripe files.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, goToMode } from './helpers.mjs';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: held-sale-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. No payment here can touch a real card.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: held-sale-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER_LABEL = 'HeldSaleRealStripeSeller';
const BUYER_LABEL = 'HeldSaleRealStripeBuyer';
const CRATE = { templateId: 'held-sale-real-stripe-crate', instanceId: 'held-sale-real-stripe-crate-instance', name: 'Held Sale Real Stripe Crate', priceCents: 600 };
// Outside Washington.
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

// --- The seller: a verified account, a lándlet and one priced product placed on it, and NO payout account. ---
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
const made = await post(sellerPage, '/api/catalog', { templateId: CRATE.templateId, name: CRATE.name, color: '#557755', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: CRATE.priceCents, sellerId: seller.sellerId });
const placedCrate = await post(sellerPage, '/api/instances', { instanceId: CRATE.instanceId, landletId: landlet.landletId, templateId: CRATE.templateId, x: 0, y: 0 });
const productMade = made.status === 201 && placedCrate.status === 201;
console.log('the crate made and placed (should be 201 201):', made.status, placedCrate.status, productMade ? '' : JSON.stringify([made.body, placedCrate.body]));
const sellerBeforeSetup = localSql(`SELECT s.seller_id, s.stripe_account_id, s.stripe_onboarding_status FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${emailForLabel(SELLER_LABEL)}'`)[0] || {};
const noAccountYet = !sellerBeforeSetup.stripe_account_id && sellerBeforeSetup.stripe_onboarding_status !== 'complete';
console.log('the seller has no payout account yet (should be true):', noAccountYet, JSON.stringify({ account: sellerBeforeSetup.stripe_account_id ?? null, status: sellerBeforeSetup.stripe_onboarding_status ?? null }));

// --- The buyer: a verified account. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');

// The platform's available TEST balance has to cover the late Transfer. The sale itself adds less than the seller's part to it (Stripe
// takes its own fee from the charge, which is more than the commission: #5126), and this test account's balance is whatever other runs
// left. So the balance is topped up first the way Stripe documents for test mode: a payment on the platform with the test method whose
// money is available at once. This is the test's own Stripe call, like the card confirmation below; the app has no route for it.
//
// #5920: a fixed $20 was not always enough. On 2026-12-28 the account's available balance fell by about $8,500 within an hour while
// its pending balance stood near -$1,510, and from then on Stripe refused every late Transfer ("insufficient available funds") although
// the available figure printed here was positive. So the top-up is sized by what is short: the account's money by where it came from is
// read first (a Transfer with no source charge draws on the card part), money owed back out of pending is counted against it, and the
// payment is as large as it takes to leave the Transfer covered with room to spare. What was read is printed, with the account's last
// payouts, so a run that is still refused says which of the two it was.
const TRANSFER_ROOM_CENTS = CRATE.priceCents + 1400;
const usdRows = (list) => (list || []).filter((b) => b.currency === 'usd');
const partOf = (rows, type) => rows.reduce((sum, b) => sum + (b.source_types && Number.isInteger(b.source_types[type]) ? b.source_types[type] : (b.source_types ? 0 : b.amount)), 0);
async function balanceBySource() {
  const { body } = await stripe('GET', 'balance');
  const available = usdRows(body?.available); const pending = usdRows(body?.pending);
  const all = (rows) => rows.reduce((sum, b) => sum + b.amount, 0);
  return {
    available: all(available), pending: all(pending), cardAvailable: partOf(available, 'card'), cardPending: partOf(pending, 'card'),
    bankAvailable: partOf(available, 'bank_account'), bankPending: partOf(pending, 'bank_account'), reserved: all(usdRows(body?.connect_reserved)),
  };
}
// What a Transfer from the balance can count on, read the cautious way: the smaller of the whole and the card part, each less what its pending owes.
const transferCover = (b) => Math.min(b.available + Math.min(0, b.pending), b.cardAvailable + Math.min(0, b.cardPending));
const balanceAtStart = await balanceBySource();
const shortCents = Math.max(0, TRANSFER_ROOM_CENTS - transferCover(balanceAtStart));
// The payment that leaves `shortCents` after Stripe's own fee on it (2.9% and 30 cents), never under $20, never over $9,000.
const topUpCents = Math.min(900000, Math.max(2000, Math.ceil((shortCents + 30) / 0.971)));
const lastPayouts = await stripe('GET', 'payouts?limit=3');
console.log(`NOTE: the platform's test balance by source before the top-up ${JSON.stringify(balanceAtStart)}; a Transfer could count on ${transferCover(balanceAtStart)}, short by ${shortCents}, so the top-up is ${topUpCents}`);
console.log(`NOTE: the test account's last payouts (${lastPayouts.status}):`, JSON.stringify((lastPayouts.body?.data || []).map((p) => ({ amount: p.amount, status: p.status, automatic: p.automatic, created: new Date(p.created * 1000).toISOString(), source_type: p.source_type }))));
const topUp = await stripe('POST', 'payment_intents', {
  amount: String(topUpCents), currency: 'usd', payment_method: 'pm_card_bypassPending', confirm: 'true',
  'automatic_payment_methods[enabled]': 'true', 'automatic_payment_methods[allow_redirects]': 'never', description: 'e2e held-sale: test balance top-up',
});
console.log('test balance top-up (should be succeeded):', topUp.body?.status, topUp.body?.error?.message || '');
const balanceToppedUp = await balanceBySource();
console.log(`NOTE: after the top-up ${JSON.stringify(balanceToppedUp)}; a Transfer could count on ${transferCover(balanceToppedUp)}`);

// 1. Buy: one charge on the platform, marked held; a ledger row; nothing transferred.
const platformBefore = await balanceOf();
const quote = await fetchJson(page, `/api/instances/${CRATE.instanceId}/purchase-quote`);
const started = await post(page, `/api/instances/${CRATE.instanceId}/purchase`, { shippingAddress: SHIPPING_ADDRESS, expectedUnitPriceCents: CRATE.priceCents });
console.log('quote and purchase (should be 200 paysWithCard, then 200 with a payment):', quote.status, quote.body?.paysWithCard, started.status, JSON.stringify({ totalCents: started.body?.totalCents, error: started.body?.error, code: started.body?.code }));
const intentId = typeof started.body?.paymentIntentId === 'string' ? started.body.paymentIntentId : null;
if (started.status !== 200 || !intentId) {
  console.log('FAIL: Stripe test mode: a held sale could not be started, so nothing after it can be checked');
  await browser.close();
  await sellerBrowser.close();
  process.exit(1);
}
// The buyer's card, as the payment sheet would confirm it: Stripe's test payment method whose money is available at once.
const confirmed = await stripe('POST', `payment_intents/${intentId}/confirm`, { payment_method: 'pm_card_bypassPending', return_url: 'https://example.com/' });
const finalized = await post(page, '/api/purchases/finalize', { paymentIntentId: intentId });
const purchase = finalized.body?.purchase || (finalized.body?.purchases || [])[0] || null;
const intentPaid = (await stripe('GET', `payment_intents/${intentId}`)).body || {};
const purchaseId = purchase?.purchaseId ?? null;
const share = purchase ? purchase.totalCents - purchase.commissionCents : null;
const heldRows = () => localSql(`SELECT state, amount_cents, transfer_id FROM held_seller_shares WHERE purchase_id = '${purchaseId}'`);
const lateTransfers = async () => (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(`held-${purchaseId}`)}&limit=10`)).body?.data || [];
const heldAfterBuy = purchaseId ? heldRows() : [];
const transfersAfterBuy = purchaseId ? await lateTransfers() : [];
const platformPaid = await balanceOf();
console.log('confirmed and finalized (should be succeeded, one purchase, a held row of the share, no transfer):', confirmed.body?.status, confirmed.body?.error?.message || '', finalized.status,
  JSON.stringify({ purchaseId, totalCents: purchase?.totalCents, commissionCents: purchase?.commissionCents, share }), JSON.stringify(heldAfterBuy), transfersAfterBuy.length,
  '| the payment at Stripe:', JSON.stringify({ amount: intentPaid.amount, destination: intentPaid.transfer_data?.destination ?? null, fee: intentPaid.application_fee_amount ?? null, held: intentPaid.metadata?.held ?? null }));
const boughtHeld = quote.status === 200 && quote.body?.paysWithCard === true && confirmed.body?.status === 'succeeded' && [200, 201].includes(finalized.status)
  && purchase?.totalCents === CRATE.priceCents && intentPaid.amount === CRATE.priceCents && !intentPaid.transfer_data && !intentPaid.application_fee_amount && intentPaid.metadata?.held === 'true'
  && heldAfterBuy.length === 1 && heldAfterBuy[0].state === 'held' && heldAfterBuy[0].amount_cents === share && transfersAfterBuy.length === 0;
const waiting = (await fetchJson(sellerPage, '/api/sellers/me/payouts')).body?.heldWaiting;
console.log('the seller\'s Payouts read (should be 1 sale, the share, not stopped):', JSON.stringify(waiting));
const sellerTold = waiting?.count === 1 && waiting.cents === share && waiting.stopped === false;

// 2. The seller sets up payouts. A real Stripe Connect TEST account made through the app's own onboarding route with Stripe's
// documented instant-verification values (not a real person's).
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

const sellerAccountId = localSql(`SELECT s.stripe_account_id AS id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${emailForLabel(SELLER_LABEL)}'`)[0]?.id ?? null;
// The app pays what it held when it reads the account as complete; reading again is what the cron does if Stripe was not ready
// (a late Transfer waits when the platform's available balance is short of it).
let late = purchaseId ? await lateTransfers() : [];
for (let attempt = 0; attempt < 8 && sellerAccountComplete && late.length === 0; attempt++) {
  await sellerPage.waitForTimeout(5000);
  const read = await fetchJson(sellerPage, '/api/sellers/me/stripe-account?refresh=1');
  late = await lateTransfers();
  console.log(`waiting for the late Transfer, round ${attempt + 1}: read ${read.status} ${read.body?.status ?? ''}; transfers in the sale's group: ${late.length}`);
}
const platformAfterTransfer = await balanceOf();
console.log(`NOTE: the platform's test balance by source after the wait for the late Transfer ${JSON.stringify(await balanceBySource())}`);
const heldAfterSetup = purchaseId ? heldRows() : [];
console.log(`NOTE: the platform's test balance (available/pending) before the sale ${platformBefore.available}/${platformBefore.pending}, after it ${platformPaid.available}/${platformPaid.pending}, after the late Transfer ${platformAfterTransfer.available}/${platformAfterTransfer.pending}; late Transfers found: ${JSON.stringify(late.map((t) => ({ amount: t.amount, toTheSeller: t.destination === sellerAccountId, source: t.source_transaction ?? null })))}`);
const paidLate = sellerAccountComplete && late.length === 1 && late[0].destination === sellerAccountId && late[0].amount === share && !late[0].source_transaction
  && heldAfterSetup[0]?.state === 'transferred' && heldAfterSetup[0].transfer_id === late[0].id;
console.log('the late Transfer (should be one, the share, to the seller, no source charge; the ledger row transferred):', paidLate, JSON.stringify(heldAfterSetup));
const waitingAfter = (await fetchJson(sellerPage, '/api/sellers/me/payouts')).body?.heldWaiting;
const nothingWaiting = waitingAfter?.count === 0 && waitingAfter.cents === 0;

// 3. The seller refunds the order: the buyer's 99% from the charge, the seller's part back out of the late Transfer.
const refundCents = Math.round(CRATE.priceCents * 0.99);
const refunded = purchaseId ? await post(sellerPage, `/api/purchases/${purchaseId}/refund`, {}) : { status: 0, body: null };
const charge = (await stripe('GET', `payment_intents/${intentId}?expand[]=latest_charge`)).body?.latest_charge || {};
const refunds = (await stripe('GET', `refunds?payment_intent=${intentId}&limit=10`)).body?.data || [];
const transferNow = late[0] ? (await stripe('GET', `transfers/${late[0].id}`)).body || {} : {};
const reversals = late[0] ? (await stripe('GET', `transfers/${late[0].id}/reversals?limit=10`)).body?.data || [] : [];
console.log('the refund (should be 200):', refunded.status, refunded.body?.error || '', '| at Stripe:', JSON.stringify({
  charge: { amount: charge.amount, refunded: charge.amount_refunded }, refunds: refunds.map((r) => ({ amount: r.amount, status: r.status })),
  transfer: { amount: transferNow.amount, reversed: transferNow.amount_reversed }, reversals: reversals.map((r) => ({ amount: r.amount })),
}), `| should be: refunded ${refundCents}, reversed ${share}`);
const refundRight = refunded.status === 200 && Boolean(refunded.body?.purchase?.refundedAt)
  && charge.amount_refunded === refundCents && refunds.length === 1 && refunds[0].amount === refundCents
  && transferNow.amount_reversed === share && reversals.length === 1 && reversals[0].amount === share;
// Asked again, the refund is refused and nothing more moves at Stripe.
const again = purchaseId ? await post(sellerPage, `/api/purchases/${purchaseId}/refund`, {}) : { status: 0 };
const chargeAgain = (await stripe('GET', `payment_intents/${intentId}?expand[]=latest_charge`)).body?.latest_charge || {};
const refusedSecondTime = again.status === 409 && chargeAgain.amount_refunded === refundCents;
console.log('the refund asked a second time (should be 409, and Stripe unchanged):', again.status, chargeAgain.amount_refunded);

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working.
// A re-send of the payout form that Stripe refused leaves the browser's own line for that 400 on the seller's page.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
const dropOne = (list, status) => { const at = list.findIndex((e) => new RegExp(`Failed to load resource: the server responded with a status of ${status}`).test(e)); if (at >= 0) list.splice(at, 1); };
if (again.status === 409) dropOne(sellerErrors, 409);
console.log('product made / no account yet / bought held / seller told / seller complete / paid late / nothing waiting / refund right / refused a second time:',
  productMade, noAccountYet, boughtHeld, sellerTold, sellerAccountComplete, paidLate, nothingWaiting, refundRight, refusedSecondTime);
const pass = productMade && noAccountYet && boughtHeld && sellerTold && sellerAccountComplete && paidLate && nothingWaiting && refundRight && refusedSecondTime
  && errors.length === 0 && sellerErrors.length === 0;
await browser.close();
await sellerBrowser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
const LABEL = 'Stripe test mode: a sale before payouts is one charge on the platform with the share held, a late Transfer pays it when set-up is complete, and a refund takes both back';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
