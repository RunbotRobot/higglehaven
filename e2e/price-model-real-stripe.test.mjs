// #5817 (leaf 11 of #5795): the price model against Stripe's TEST mode. With BANK_PRICE_MODEL_ENABLED on (this file's own throwaway
// server only; the live Worker's switch is not touched) a seller prices a product at $20.00 by bank and a shopper pays for it by card.
// The unit suite and the faked-Stripe walk (e2e/fake-stripe-price-model.test.mjs) hold the arithmetic and the app's side; what only
// Stripe itself can answer is asked here, through the app's real routes:
//   1. the seller types a bank price of $20.00 and the product is $20.70 in the world;
//   2. Buy by card is one charge of $20.70 on the platform, with no destination and no fee, and one Transfer of $19.40 to the seller
//      (exactly 97% of the bank price), which the seller's Stripe balance shows;
//   3. the fee Stripe really took on that charge is what the model reckoned ($0.90), and the order stores Stripe's own figure, read
//      from the charge's balance transaction: a read that until now only a fake had answered;
//   4. the seller's refund sends the buyer $19.80 (99% of the bank price) in one refund and takes the seller's $19.40 back in one
//      reversal, so what the card companies kept ($0.90) is exactly what does not come back, and higglehaven is left with nothing of it;
//   5. My purchases says the order was priced by the model and shows what the card was charged.
//
// No sales tax here, and a product that ships nowhere, so the figures are the design's first row. This only ever runs with the
// test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate) and refuses any other key; the card is Stripe's own
// test payment method, and the seller is a Stripe Connect TEST account made with Stripe's documented test values.
//
// Skips (not fails) when E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY aren't set, like the other real-Stripe files.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, goToMode } from './helpers.mjs';
import { cardTotalCents, sharesOfBankPrice } from '../shared/bank-price.js';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: price-model-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file calls Stripe itself, so it refuses anything but a test-mode key. No payment here can touch a real card.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: price-model-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER_LABEL = 'PriceModelRealStripeSeller';
const BUYER_LABEL = 'PriceModelRealStripeBuyer';
const PRODUCT = { templateId: 'price-model-real-stripe-avatar', instanceId: 'price-model-real-stripe-instance', name: 'Price Model Real Stripe Avatar' };
const BANK_CENTS = 2000;
const CARD_CENTS = cardTotalCents(BANK_CENTS); // 2070
const SELLER_CENTS = sharesOfBankPrice(BANK_CENTS).sellerUnits / 1_000_000; // 1940, a whole number of cents at this price
const MODELLED_FEE_CENTS = Math.round(CARD_CENTS * 0.029) + 30; // 90
const REFUND_CENTS = Math.round(BANK_CENTS * 0.99); // 1980

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [pathAndQuery, options]);
}
const post = (page, pathAndQuery, body) => fetchJson(page, pathAndQuery, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// Stripe's own API, test mode, for the two things the app has no route for: confirming the payment with a test card (a person does
// this in the payment sheet) and reading what Stripe then holds. The key is never printed. `account` asks as one of the platform's
// own connected TEST accounts (the seller this file made), for its balance only.
async function stripe(method, pathAndQuery, params, account) {
  const res = await fetch(`https://api.stripe.com/v1/${pathAndQuery}`, {
    method,
    headers: { authorization: `Bearer ${SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded', ...(account ? { 'stripe-account': account } : {}) },
    body: params ? new URLSearchParams(params) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
// A Stripe balance in cents, money still pending included: a card payment's money is pending for days, and what matters here is
// what the account holds in all.
async function balanceOf(account) {
  const { body } = await stripe('GET', 'balance', undefined, account);
  const usd = (list) => (list || []).filter((b) => b.currency === 'usd').reduce((sum, b) => sum + b.amount, 0);
  return { total: usd(body?.available) + usd(body?.pending) };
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

// --- The seller: a verified account, a lándlet, and a real Stripe Connect TEST account made through the app's own onboarding route
// with Stripe's documented instant-verification values (not a real person's). The seller's page stays open for the refund. ---
const { browser: sellerBrowser, page: sellerPage, errors: sellerErrors } = await launchPage({ promptAnswer: SELLER_LABEL });
await signUpAndVerifyWithRealCard(sellerPage, SELLER_LABEL, '4242424242424242');
const config = (await fetchJson(sellerPage, '/api/basket-config')).body;
console.log('this file\'s server says the price model is on (should be true):', config?.bankPriceModel);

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

// 1. The seller types a bank price. An avatar: it ships nowhere, so the price is the whole of what is charged.
const made = await post(sellerPage, '/api/catalog', {
  templateId: PRODUCT.templateId, name: PRODUCT.name, category: 'avatar', color: '#557755', dimensions: { width: 1, depth: 1, height: 1 },
  priceTyped: 'bank', bankPriceCents: BANK_CENTS, sellerId: seller.sellerId,
});
const placed = await post(sellerPage, '/api/instances', { instanceId: PRODUCT.instanceId, landletId: landlet.landletId, templateId: PRODUCT.templateId, x: 0, y: 0 });
const [priced] = localSql(`SELECT price_cents AS card, bank_price_cents AS bank, price_typed AS typed FROM catalog_templates WHERE template_id = '${PRODUCT.templateId}'`);
console.log(`product made and placed (should be 201 201), stored as (should be ${CARD_CENTS} in the world, ${BANK_CENTS} by bank, typed bank):`, made.status, placed.status, JSON.stringify(priced ?? null), made.status === 201 ? '' : JSON.stringify(made.body));
const productRight = made.status === 201 && placed.status === 201 && priced?.card === CARD_CENTS && priced?.bank === BANK_CENTS && priced?.typed === 'bank';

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
const [sellerRow] = localSql(`SELECT s.stripe_account_id AS id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${emailForLabel(SELLER_LABEL)}'`);
const sellerAccountId = sellerRow?.id ?? null;

// --- The buyer: a verified account. Buy is asked of the app's real route from this signed-in page. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');

// 2. Buy by card: one charge on the platform of the price in the world, and one Transfer of the seller's 97% of the bank price.
const sellerBefore = sellerAccountId ? await balanceOf(sellerAccountId) : { total: 0 };
const started = await post(page, `/api/instances/${PRODUCT.instanceId}/purchase`, { quantity: 1, paymentMethod: 'card', idempotencyKey: 'price-model-real-1' });
console.log(`Buy by card (should be 200, ${CARD_CENTS} to charge, by card):`, started.status, JSON.stringify({ chargeCents: started.body?.chargeCents, paymentMethod: started.body?.paymentMethod, taxCents: started.body?.taxCents, error: started.body?.error, code: started.body?.code }));
const intentId = typeof started.body?.paymentIntentId === 'string' ? started.body.paymentIntentId : null;
if (started.status !== 200 || !intentId) {
  console.log('FAIL: Stripe test mode: the product priced by the model could not be bought, so nothing after it can be checked');
  await browser.close();
  await sellerBrowser.close();
  process.exit(1);
}
const confirmed = await stripe('POST', `payment_intents/${intentId}/confirm`, { payment_method: 'pm_card_visa', return_url: 'https://example.com/' });
let finalized = await post(page, '/api/purchases/finalize', { paymentIntentId: intentId });
const group = started.body.basketOrderId;
const transfersNow = async () => (group ? (await stripe('GET', `transfers?transfer_group=${encodeURIComponent(group)}&limit=10`)).body?.data || [] : []);
const storedFee = () => localSql(`SELECT stripe_fee_cents AS fee FROM basket_orders WHERE basket_order_id = '${group}'`)[0]?.fee ?? null;
let transfers = await transfersNow();
// The seller's Transfer is made by the app when the order is finalized, and the fee is stored once Stripe has worked it out; asking
// again is what the cron does if Stripe was not ready the first time.
for (let attempt = 0; attempt < 6 && (transfers.length === 0 || storedFee() === null); attempt++) {
  await new Promise((r) => setTimeout(r, 5000));
  finalized = await post(page, '/api/purchases/finalize', { paymentIntentId: intentId });
  transfers = await transfersNow();
}
const purchase = finalized.body?.purchase || (finalized.body?.purchases || [])[0] || null;
const intentPaid = (await stripe('GET', `payment_intents/${intentId}?expand[]=latest_charge.balance_transaction`)).body || {};
const stripesOwnFee = intentPaid.latest_charge?.balance_transaction?.fee ?? null;
const sellerPaid = sellerAccountId ? await balanceOf(sellerAccountId) : { total: 0 };
console.log('confirmed and finalized (should be succeeded, 200):', confirmed.body?.status, finalized.status,
  '| the order:', JSON.stringify(purchase && { totalCents: purchase.totalCents, commissionCents: purchase.commissionCents, cardChargeCents: purchase.cardChargeCents, paymentMethod: purchase.paymentMethod }),
  '| at Stripe:', JSON.stringify({ amount: intentPaid.amount, destination: intentPaid.transfer_data?.destination ?? null, fee: intentPaid.application_fee_amount ?? null }),
  '| transfers:', JSON.stringify(transfers.map((t) => ({ amount: t.amount, toTheSeller: t.destination === sellerAccountId }))), `(should be one of ${SELLER_CENTS})`,
  '| the seller\'s balance rose by:', sellerPaid.total - sellerBefore.total);
const paidRight = started.body.chargeCents === CARD_CENTS && started.body.paymentMethod === 'card' && (started.body.taxCents ?? 0) === 0
  && confirmed.body?.status === 'succeeded' && [200, 201].includes(finalized.status)
  && purchase?.totalCents === BANK_CENTS && purchase?.commissionCents === BANK_CENTS - SELLER_CENTS && purchase?.cardChargeCents === CARD_CENTS - BANK_CENTS
  // One charge on the platform, with no destination and no application fee; the seller is paid by one Transfer afterwards.
  && intentPaid.amount === CARD_CENTS && !intentPaid.transfer_data && !intentPaid.application_fee_amount
  && transfers.length === 1 && transfers[0].destination === sellerAccountId && transfers[0].amount === SELLER_CENTS
  && sellerPaid.total - sellerBefore.total === SELLER_CENTS;

// 3. What Stripe really took, against what the model reckoned, and what the order stores.
const fee = storedFee();
console.log(`the fee: Stripe took ${stripesOwnFee}, the model reckoned ${MODELLED_FEE_CENTS}, the order stores ${fee} (all three should be ${MODELLED_FEE_CENTS})`);
console.log(`NOTE: of the ${CARD_CENTS} charged, Stripe kept ${stripesOwnFee} and the seller was sent ${transfers[0]?.amount}: ${CARD_CENTS - (stripesOwnFee ?? 0) - (transfers[0]?.amount ?? 0)} cents are left on the platform, the builder's 20 and higglehaven's 20`);
const feeRight = stripesOwnFee === MODELLED_FEE_CENTS && fee === stripesOwnFee;

// 4. The seller refunds it: 99% of the bank price goes back, the seller's whole share comes back, and nothing is left over.
const refunded = purchase ? await post(sellerPage, `/api/purchases/${purchase.purchaseId}/refund`, {}) : { status: 0, body: null };
const after = (await stripe('GET', `payment_intents/${intentId}?expand[]=latest_charge`)).body || {};
const charge = after.latest_charge || {};
const refunds = (await stripe('GET', `refunds?payment_intent=${intentId}&limit=10`)).body?.data || [];
const transfer = transfers[0] ? (await stripe('GET', `transfers/${transfers[0].id}`)).body || {} : {};
const reversals = transfers[0] ? (await stripe('GET', `transfers/${transfers[0].id}/reversals?limit=10`)).body?.data || [] : [];
const sellerAfter = sellerAccountId ? await balanceOf(sellerAccountId) : { total: 0 };
const leftOnPlatform = CARD_CENTS - (stripesOwnFee ?? 0) - (transfer.amount ?? 0) + (transfer.amount_reversed ?? 0) - (charge.amount_refunded ?? 0);
console.log('the refund (should be 200):', refunded.status, refunded.body?.error || '', '| at Stripe:', JSON.stringify({
  charge: { amount: charge.amount, refunded: charge.amount_refunded }, refunds: refunds.map((r) => ({ amount: r.amount, status: r.status })),
  transfer: { amount: transfer.amount, reversed: transfer.amount_reversed }, reversals: reversals.map((r) => ({ amount: r.amount })),
}), `| should be: refunded ${REFUND_CENTS}, reversed ${SELLER_CENTS}`, '| the seller\'s balance against before the sale:', sellerAfter.total - sellerBefore.total, '| left on the platform of this payment (should be 0):', leftOnPlatform);
const refundRight = refunded.status === 200 && Boolean(refunded.body?.purchase?.refundedAt)
  && charge.amount === CARD_CENTS && charge.amount_refunded === REFUND_CENTS && refunds.length === 1 && refunds[0].amount === REFUND_CENTS
  && transfer.amount_reversed === SELLER_CENTS && reversals.length === 1 && reversals[0].amount === SELLER_CENTS
  && sellerAfter.total - sellerBefore.total === 0 && leftOnPlatform === 0;

// 5. What the buyer reads: the order was priced by the model, the card was charged the price in the world, and it is refunded.
const mine = ((await fetchJson(page, '/api/purchases/mine')).body?.purchases || []).find((p) => p.productName === PRODUCT.name) || null;
console.log('My purchases (should be priced by the model, charged 2070, refunded):', JSON.stringify(mine && { priceModel: mine.priceModel, chargedCents: mine.chargedCents, paymentMethod: mine.paymentMethod, refunded: Boolean(mine.refundedAt) }));
const shownRight = mine?.priceModel === true && mine?.chargedCents === CARD_CENTS && mine?.paymentMethod === 'card' && Boolean(mine?.refundedAt);

// Until the card step is cleared the adult gate answers the world's background reads with a 403; that is the gate working. A re-send
// of the payout form that Stripe refused leaves the browser's own line for that 400 on the seller's page. Any other error counts.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}
console.log('model on / product right / seller complete / paid right / fee right / refund right / shown right:',
  config?.bankPriceModel === true, productRight, sellerAccountComplete, paidRight, feeRight, refundRight, shownRight);
const pass = config?.bankPriceModel === true && productRight && sellerAccountComplete && paidRight && feeRight && refundRight && shownRight
  && errors.length === 0 && sellerErrors.length === 0;
await browser.close();
await sellerBrowser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
const LABEL = 'Stripe test mode: a product at $20.00 by bank is one charge of $20.70 and one transfer of $19.40, Stripe\'s own fee is the $0.90 reckoned and is stored, and its refund returns $19.80 and leaves nothing over';
console.log(pass ? `PASS: ${LABEL}` : `FAIL: ${LABEL}`);
process.exit(pass ? 0 : 1);
