// #5135: the tab, against Stripe's TEST mode. A purchase too small for a card goes on a tab and is collected later from a card the
// shopper saved. Everything about it was built with Stripe faked at the fetch boundary; this file asks Stripe itself:
//   1. Does a card saved through the app's own set-up (a SetupIntent on the shopper's tab Customer) come back as a card the app
//      can keep, and can it be charged later with the shopper away (off-session)?
//   2. When a small product brings the tab to the card minimum, is the one off-session payment made for the whole figure, and is
//      each seller then sent their share from it, with the sales tax left on the platform?
//   3. What does Stripe answer when that saved card refuses an off-session charge, and does the app leave the tab owed, nothing
//      bought and nobody paid?
// Sales tax is on as well (tabs and sales tax together is what #5135's last piece allows), so every figure below carries
// Washington tax worked out from a ZIP the buyer sends.
//
// The page is not driven here (the tab's page flow is unit-tested in src/shop/tabBuy.test.js): the card is saved and the
// products are bought through the app's real routes from the buyer's signed-in page, and the card set-up is confirmed at Stripe
// with its documented test cards, which is the step Stripe's card field performs for a person.
//
// It runs only with the test-mode keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate), and only on its own server with
// TAB_PURCHASES_ENABLED and SALES_TAX_ENABLED on (TAB_TEST_FILES there): the live Worker's switches are not touched. Skips, not
// fails, when the keys are not set. Self-contained, by this suite's convention.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, goToMode } from './helpers.mjs';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: tab-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. No payment here can touch a real card.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: tab-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER_LABEL = 'TabRealStripeSeller';
const BUYER_LABEL = 'TabRealStripeBuyer';
const DECLINED_LABEL = 'TabRealStripeDeclined';
// A Washington ZIP (Seattle). The tax is worked out from whatever rate the app used, read back from its own answers.
const TAX_ZIP = '98109';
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

// Saves a card for the tab the way the page does, with Stripe's card field replaced by one of its documented test cards: the app
// makes the SetupIntent, Stripe confirms it, and the app reads it back and keeps the card.
async function saveTabCard(page, testCard) {
  const setup = await post(page, '/api/tab/card-setup', { agreed: true });
  const setupIntentId = String(setup.body?.clientSecret || '').split('_secret_')[0];
  const confirmed = setupIntentId ? await stripe('POST', `setup_intents/${setupIntentId}/confirm`, { payment_method: testCard }) : { status: 0, body: null };
  const kept = await post(page, '/api/tab/card-confirm', { setupIntentId });
  return { setup: setup.status, atStripe: confirmed.body?.status || confirmed.body?.error?.code || confirmed.status, kept: kept.status, card: kept.body?.card || null, error: kept.body?.error };
}
const buyOnTab = (page, instanceId) => post(page, `/api/instances/${instanceId}/purchase`, { payOnTab: true, taxZip: TAX_ZIP });
const taxOn = (priceCents, rateBps) => Math.floor((priceCents * rateBps + 5000) / 10000); // the app's own rounding (worker/lib/sales-tax-amount.js)
const userIdOf = async (page) => (await fetchJson(page, '/api/auth/me')).body?.user?.userId;

// --- The seller: a verified account, a lándlet, three small avatars placed on it, and a real Stripe Connect TEST account made
// through the app's own onboarding route with Stripe's documented instant-verification values (not a real person's). ---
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

const PRODUCTS = { a: 30, b: 25, c: 10 };
const instanceOf = {};
for (const [tag, priceCents] of Object.entries(PRODUCTS)) {
  const templateId = `tab-real-stripe-${tag}`;
  const made = await post(sellerPage, '/api/catalog', { templateId, name: `Tab Real Stripe ${tag.toUpperCase()}`, category: 'avatar', color: '#557755', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId });
  instanceOf[tag] = `tab-real-stripe-${tag}-instance`;
  const placed = await post(sellerPage, '/api/instances', { instanceId: instanceOf[tag], landletId: landlet.landletId, templateId, x: Object.keys(instanceOf).length, y: 0 });
  console.log(`a ${priceCents}-cent avatar made and placed (should be 201 201):`, made.status, placed.status, made.status === 201 && placed.status === 201 ? '' : JSON.stringify([made.body, placed.body]));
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
await sellerBrowser.close();

// The rate for a ZIP alone: the app asks the state's service first and falls back to answers it has stored, so one is stored here
// (two agreeing answers for the ZIP are what the stored tier needs), and the run does not depend on the state's service.
const quarter = `${new Date().getUTCFullYear()}Q${Math.floor(new Date().getUTCMonth() / 3) + 1}`;
localSql(`INSERT INTO wa_sales_tax_rate_answers (address_key, quarter, zip5, location_code, rate_bps, result_code) VALUES ('||${TAX_ZIP}', '${quarter}', '${TAX_ZIP}', ${STORED_LOCATION_CODE}, ${STORED_RATE_BPS}, 5), ('tab real stripe|seattle|${TAX_ZIP}', '${quarter}', '${TAX_ZIP}', ${STORED_LOCATION_CODE}, ${STORED_RATE_BPS}, 2) ON CONFLICT(address_key, quarter) DO NOTHING`);

// --- 1 and 2. A buyer whose saved card works. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');
await fetchJson(page, '/api/builders/me');
const buyerUserId = await userIdOf(page);

const saved = await saveTabCard(page, 'pm_card_visa');
console.log('card saved for the tab (should be 200, succeeded, 200, visa 4242):', JSON.stringify(saved));
const cardSaved = saved.setup === 200 && saved.atStripe === 'succeeded' && saved.kept === 200 && saved.card?.brand === 'visa' && saved.card?.last4 === '4242';

const offered = (await fetchJson(page, `/api/instances/${instanceOf.a}/purchase-quote`)).body?.tabOffer;
const first = await buyOnTab(page, instanceOf.a);
const [lineA] = localSql(`SELECT l.amount_cents, l.tax_cents, l.tax_rate_bps, t.amount_cents AS tab_cents, t.state FROM purchase_tab_lines l JOIN purchase_tabs t ON t.tab_id = l.tab_id WHERE t.user_id = '${buyerUserId}'`);
const rateBps = lineA?.tax_rate_bps;
const taxA = Number.isInteger(rateBps) ? taxOn(PRODUCTS.a, rateBps) : null;
console.log('the offer:', JSON.stringify(offered), '| the first small product (should be 201, on the tab with its tax):', first.status, JSON.stringify(first.body?.tab || first.body), '| its line:', JSON.stringify(lineA));
const onTheTab = offered?.action === 'add' && offered.hasCard === true
  && first.status === 201 && first.body.tab.onTab === true && Number.isInteger(taxA) && taxA > 0
  && first.body.tab.taxCents === taxA && first.body.tab.tabCents === PRODUCTS.a + taxA
  && lineA.amount_cents === PRODUCTS.a && lineA.tax_cents === taxA && lineA.tab_cents === PRODUCTS.a + taxA && lineA.state === 'open'
  && ((await fetchJson(page, '/api/purchases/mine')).body?.purchases || []).length === 0; // nothing is a purchase until the tab is collected

// The second product brings the tab to the card minimum: the saved card is charged for the whole figure with the shopper away.
const taxB = Number.isInteger(rateBps) ? taxOn(PRODUCTS.b, rateBps) : 0;
const wholeCents = PRODUCTS.a + (taxA || 0) + PRODUCTS.b + taxB;
const second = await buyOnTab(page, instanceOf.b);
const mine = ((await fetchJson(page, '/api/purchases/mine')).body?.purchases || []).map((p) => ({ productName: p.productName, totalCents: p.totalCents, taxCents: p.taxCents, basketOrderId: p.basketOrderId }));
const basketOrderId = mine[0]?.basketOrderId || null;
const orders = basketOrderId ? localSql(`SELECT total_cents, commission_cents, tax_cents FROM purchases WHERE basket_order_id = '${basketOrderId}' ORDER BY total_cents DESC`) : [];
const transfers = basketOrderId ? (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(basketOrderId)}&limit=10`)).body?.data || [] : [];
const charge = transfers[0]?.source_transaction ? (await stripe('GET', `charges/${transfers[0].source_transaction}`)).body : null;
const intent = charge?.payment_intent ? (await stripe('GET', `payment_intents/${charge.payment_intent}`)).body : null;
const sellerShareCents = orders.reduce((sum, o) => sum + o.total_cents - o.commission_cents, 0);
const taxCents = orders.reduce((sum, o) => sum + o.tax_cents, 0);
console.log(`the second (should be 201, charged; the whole figure is ${wholeCents}):`, second.status, JSON.stringify(second.body?.tab || second.body), '| My purchases:', JSON.stringify(mine),
  '| at Stripe:', JSON.stringify({ charge: charge && { amount: charge.amount, paid: charge.paid, card: charge.payment_method_details?.card?.last4 }, payment: intent && { status: intent.status, amount: intent.amount, hasCustomer: Boolean(intent.customer), forThisTab: Boolean(intent.metadata?.tabId) },
    transfers: transfers.map((t) => ({ amount: t.amount, fromTheCharge: t.source_transaction === charge?.id })) }), `| the seller's share should be ${sellerShareCents}, the tax ${taxCents}`);
const collected = second.status === 201 && second.body.tab.charged === true && second.body.tab.onTab === false && second.body.tab.taxCents === taxB
  && mine.length === 2 && orders.length === 2 && orders[0].total_cents === PRODUCTS.a && orders[0].tax_cents === taxA && orders[1].total_cents === PRODUCTS.b && orders[1].tax_cents === taxB
  && mine.every((p) => p.taxCents === (p.totalCents === PRODUCTS.a ? taxA : taxB))
  // One payment for the whole figure, made on the shopper's own tab Customer with the saved card, and it succeeded.
  && charge?.amount === wholeCents && charge.paid === true && charge.payment_method_details?.card?.last4 === '4242'
  && intent?.status === 'succeeded' && intent.amount === wholeCents && Boolean(intent.customer) && Boolean(intent.metadata?.tabId)
  // One transfer to the seller, from that charge, for the prices less the commission: the tax stays on the platform.
  && transfers.length === 1 && transfers[0].amount === sellerShareCents && transfers[0].source_transaction === charge.id
  && wholeCents - transfers[0].amount === orders.reduce((sum, o) => sum + o.commission_cents, 0) + taxCents;
// The seller's account was made by this file and has sold nothing else, so what it holds is this one transfer.
const sellerAfter = transfers[0]?.destination ? await balanceOf(transfers[0].destination) : null;
console.log('the seller\'s Stripe balance after it:', JSON.stringify(sellerAfter), `(should hold ${sellerShareCents})`);
const sellerPaid = sellerAfter?.total === sellerShareCents;
// The tab is settled: the next small product would open a new one, from nothing owed.
const after = (await fetchJson(page, `/api/instances/${instanceOf.c}/purchase-quote`)).body?.tabOffer;
console.log('the offer for a third small product (should be add, with nothing owed):', JSON.stringify(after));
const settled = after?.action === 'add' && after.tabCents === 0;
await browser.close();

// --- 3. A buyer whose saved card refuses the charge (Stripe's test card that saves and then declines). ---
const { browser: declinedBrowser, page: declinedPage, errors: declinedErrors } = await launchPage({ promptAnswer: DECLINED_LABEL });
await signUpAndVerifyWithRealCard(declinedPage, DECLINED_LABEL, '6011111111111117');
await fetchJson(declinedPage, '/api/builders/me');
const declinedUserId = await userIdOf(declinedPage);
const savedBad = await saveTabCard(declinedPage, 'pm_card_chargeCustomerFail');
const badFirst = await buyOnTab(declinedPage, instanceOf.a);
const badSecond = await buyOnTab(declinedPage, instanceOf.b);
const [badTab] = localSql(`SELECT state, amount_cents, basket_order_id FROM purchase_tabs WHERE user_id = '${declinedUserId}'`);
const badOrders = localSql(`SELECT status, payment_intent_id FROM basket_orders WHERE user_id = '${declinedUserId}'`);
const badIntent = badOrders[0]?.payment_intent_id ? (await stripe('GET', `payment_intents/${badOrders[0].payment_intent_id}`)).body : null;
const badOwned = localSql(`SELECT a.template_id FROM owned_avatars a JOIN builders b ON b.builder_id = a.builder_id WHERE b.user_id = '${declinedUserId}' AND a.template_id LIKE 'tab-real-stripe-%'`).map((r) => r.template_id);
const badMine = ((await fetchJson(declinedPage, '/api/purchases/mine')).body?.purchases || []).length;
console.log('a card that saves and then refuses:', JSON.stringify(savedBad), '| first:', badFirst.status, '| second (should be 402 tab_card_declined):', badSecond.status, badSecond.body?.code,
  '| the tab:', JSON.stringify(badTab), '| its order:', JSON.stringify(badOrders.map((o) => o.status)), '| the payment at Stripe:', JSON.stringify(badIntent && { status: badIntent.status, declined: badIntent.last_payment_error?.code || null, amount: badIntent.amount }),
  '| owns:', JSON.stringify(badOwned), '| purchases:', badMine);
const declinedRight = savedBad.kept === 200 && badFirst.status === 201 && badSecond.status === 402 && badSecond.body?.code === 'tab_card_declined'
  // The tab is owed again with what it held before the second product, the order is closed, and the payment cannot complete later.
  && badTab?.state === 'failed' && badTab.amount_cents === PRODUCTS.a + (taxA || 0) && badTab.basket_order_id === null
  && badOrders.length === 1 && badOrders[0].status === 'cancelled' && badIntent?.status === 'canceled'
  // The first product is theirs (it went on the tab), the second is not, and nothing is a purchase: nobody was paid.
  && badOwned.length === 1 && badOwned[0] === 'tab-real-stripe-a' && badMine === 0;
// The refused Buy is a 402 on purpose, and the browser writes one console line for it: that line is this file's own doing.
const own402 = declinedErrors.findIndex((e) => /Failed to load resource: the server responded with a status of 402/.test(e));
if (badSecond.status === 402 && own402 >= 0) declinedErrors.splice(own402, 1);
await declinedBrowser.close();

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working.
// A re-send of the payout form that Stripe refused (see the wait for the seller's account) leaves the browser's own line for that 400 on the
// seller's page. It is the one expected there; any other error still counts.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors, declinedErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
const pageErrors = [...errors, ...sellerErrors, ...declinedErrors];
console.log('seller complete / card saved / on the tab / collected / seller paid / settled / declined right:', sellerAccountComplete, cardSaved, onTheTab, collected, sellerPaid, settled, declinedRight);
console.log('page errors:', pageErrors.length ? pageErrors : 'none');
const pass = sellerAccountComplete && cardSaved && onTheTab && collected && sellerPaid && settled && declinedRight && pageErrors.length === 0;
const LABEL = 'Stripe test mode: a tab is collected off-session from the saved card for the whole figure, tax included, the seller is sent the prices less the commission, and a card that refuses leaves the tab owed and nobody paid';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
