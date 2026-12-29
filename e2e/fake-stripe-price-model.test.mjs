// #5817 (leaf 11 of #5795): the price model walked on a local world with Stripe faked, every figure read against the design's table.
//
// The model: a product has a bank price; the seller receives exactly 97% of it however the shopper pays; the builder, higglehaven and
// processing have 1% each; by card the shopper pays the least amount that leaves 99% of the bank price after the card companies take
// 2.9% and 30 cents. The unit suite holds the arithmetic and each route. What nothing else does is run the whole thing together, on the
// real Worker with every switch it needs on, and follow the money through a Stripe that takes Stripe's own fee:
//
//   1. Sellers type a price each way (the real route, and Sell's two price boxes on a phone).
//   2. One product, $20.00 by bank: bought by card through the page ($20.70), then by bank through the routes ($20.00).
//   3. A cart of two sellers, $12.00 and $7.50 by bank: $20.20 by card, one flat 30 cents.
//   4. A product with shipping, $20.00 and $6.00: $26.82 by card.
//   5. A Washington address at 10.35%: $22.84 by card, $22.07 by bank; no share is taken on the tax.
//   6. A refund of each: 99% of the bank price and all of the tax; the seller's transfer pulled back; the builder's share taken back.
//   7. A 10-cent product onto a tab, and a 9-cent one that collects it: 50 cents by card, each seller paid at the sale.
//
// For each payment the walk reads what the Worker asked of Stripe, what the fake took as its fee, what was sent to each seller and what
// was left, to the cent. No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks, and the
// server refuses every outbound request but the ones it fakes. BANK_PRICE_MODEL_ENABLED and TAB_PURCHASES_ENABLED are set for this
// file's own server process only; the live Worker's switches are not touched, and switching either on there is the owner's.
import { spawn, spawnSync, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { STRIPE_JS_STUB, stripeJsAnswers, deliverStripeEvent, WALK_WEBHOOK_SECRET } from '../scripts/fake-stripe-page.mjs';
import { cardTotalCents, bankPriceCents, sharesOfBankPrice } from '../shared/bank-price.js';
import { goToMode, payFromCard, openCartFromCard, readPurchaseConfirmation } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT || '8787';
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const controlPort = '8797';
const control = `http://127.0.0.1:${controlPort}`;
const PASSWORD = 'live-site-local-password-123'; // the seed's and live-site.mjs's local password
const U = 1_000_000; // units to a cent, as the shares are kept
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}${JSON.stringify(got) === JSON.stringify(want) ? '' : ` (expected ${JSON.stringify(want)})`}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const usd = (cents) => `$${(cents / 100).toFixed(2)}`;

function localSql(sql) {
  // The server can have the same local database open, so a read can find it busy: try a few times before giving up.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const out = execSync(`npx wrangler d1 execute higglehaven-db --local --json --command "${sql.replace(/"/g, '\\"')}"`, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
      return JSON.parse(out.slice(out.indexOf('[')))[0].results;
    } catch (err) {
      if (attempt >= 4) throw new Error(`local SQL failed: ${String(err.stderr || err.message).slice(0, 400)}`);
      execSync('sleep 2');
    }
  }
}
async function answers(url) { try { return (await fetch(url)).ok; } catch { return false; } }
async function waitUntil(test, what, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) { if (await test()) return; await sleep(500); }
  throw new Error(`${what} did not happen within ${timeoutMs} ms`);
}

// The design's own figures (its section 2), which every step below is read against. They are also what the shared module gives; a
// figure that disagreed with it would fail here before anything is walked.
same([cardTotalCents(2000), cardTotalCents(1950), cardTotalCents(2600), cardTotalCents(10), cardTotalCents(19), bankPriceCents(2000)], [2070, 2020, 2682, 41, 50, 1931], 'the design\'s card totals and typed price');
same(sharesOfBankPrice(2000).sellerUnits, 1940 * U, 'the seller\'s exact share of $20.00');

// 1. The seeded world, on the plain server e2e/run-all.mjs started (the seed needs Stripe not configured).
const seed = spawnSync('node', ['scripts/seed-local-world.mjs', '--url', base], { cwd: root, encoding: 'utf8', timeout: 180000 });
if (seed.status !== 0) console.log(`${seed.stdout}${seed.stderr}`);
check(seed.status === 0, 'the local world is seeded');

// 2. That server is stopped; the seeded sellers get a made-up complete payout account (the fake answers for it); the bench has stock; and
// the state's rate for one Seattle ZIP is stored twice, as two earlier answers would have left it, because the state's own lookup is an
// outbound request this world refuses (the Worker then uses what it has stored for the ZIP). Local database only.
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/basket-config`)), 'the plain server stopping', 20000);
await sleep(1000);
const now = new Date();
const quarter = `${now.getUTCFullYear()}Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
localSql("UPDATE sellers SET stripe_account_id = 'acct_walk_' || substr(seller_id, 8, 8), stripe_onboarding_status = 'complete', stripe_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'); "
  + "UPDATE catalog_templates SET stock_quantity = NULL WHERE name = 'Garden Bench'; DELETE FROM rate_limit_events; "
  + `INSERT OR REPLACE INTO wa_sales_tax_rate_answers (address_key, quarter, zip5, location_code, rate_bps, result_code) VALUES ('walk one|seattle|98101', '${quarter}', '98101', 1726, 1035, 2), ('walk two|seattle|98101', '${quarter}', '98101', 1726, 1035, 2);`);
const placed = localSql("SELECT i.instance_id, i.landlet_id, t.template_id, t.name, t.metadata_json, s.stripe_account_id, s.seller_id FROM placed_instances i JOIN catalog_templates t ON t.template_id = i.template_id JOIN sellers s ON s.seller_id = t.seller_id LEFT JOIN landlets l ON l.landlet_id = i.landlet_id LEFT JOIN builders hb ON hb.builder_id = l.owner_builder_id LEFT JOIN users hu ON hu.user_id = hb.user_id WHERE t.name IN ('Oak Bookshelf', 'Garden Bench', 'Terracotta Planter', 'Rustic Storage Crate', 'Moss Walker', 'Gentle Sway') ORDER BY t.name, (hu.username = 'looker') DESC, i.instance_id");
// The planter and the crate stand on looker's lándlet and on neighbor's, and instance ids are random: which one came first decided whose builder
// was credited, so this walk passed or failed on the draw. Looker's own is taken first, the one every figure below is written for.

const product = (name) => placed.find((row) => row.name === name);
const [oak, bench, planter, crate, walker, sway] = ['Oak Bookshelf', 'Garden Bench', 'Terracotta Planter', 'Rustic Storage Crate', 'Moss Walker', 'Gentle Sway'].map(product);
check([oak, bench, planter, crate, walker, sway].every((p) => p?.instance_id), `the six seeded products are placed (${placed.length} instances)`);
const looker = { account: oak.stripe_account_id, sellerId: oak.seller_id };
const neighbor = { account: planter.stripe_account_id, sellerId: planter.seller_id };
check(bench.stripe_account_id === looker.account && crate.stripe_account_id === neighbor.account && walker.stripe_account_id === neighbor.account && looker.account !== neighbor.account, 'two sellers: one has the bookshelf and the bench, the other the planter, the crate, the avatar and the animation');

// 3. The same world again, faked, with the price model and the tab switched on for this process.
const WALK_VARS = JSON.stringify({
  STRIPE_SECRET_KEY: 'sk_test_local_fake', STRIPE_PUBLISHABLE_KEY: 'pk_test_local_fake', STRIPE_WEBHOOK_SECRET: WALK_WEBHOOK_SECRET,
  PAYMENT_CHOICE_ENABLED: 'true', BANK_PRICE_MODEL_ENABLED: 'true', TAB_PURCHASES_ENABLED: 'true', BASKET_CHECKOUT_ENABLED: 'true',
  SHIPPING_COSTS_ENABLED: 'true', SALES_TAX_ENABLED: 'true', SHOP_INSTANCES_CACHE_TTL_S: '0', ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret',
});
const server = spawn('node', ['scripts/local-fake-stripe.mjs'], { cwd: root, env: { ...process.env, WALK_PORT: port, WALK_CONTROL_PORT: controlPort, WALK_VARS }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });
let browser = null;
async function end(code) {
  if (browser) await browser.close().catch(() => {});
  await fetch(`${control}/stop`, { method: 'POST' }).catch(() => {});
  await sleep(500);
  try { server.kill('SIGKILL'); } catch { /* already gone */ }
  if (code) console.log(`--- the faked world's own output (tail) ---\n${serverLog.slice(-6000)}\n--- end ---`);
  process.exit(code);
}
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-price-model (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-price-model (${err?.stack || err})`); await end(1); });

await waitUntil(async () => (await answers(`${control}/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);
const fakeState = async () => (await fetch(`${control}/state`)).json();
const ctl = async (pathname, body) => (await fetch(`${control}${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
const config = await (await fetch(`${base}/api/basket-config`)).json();
check(config.bankPriceModel === true, `the faked world says the price model is on (${JSON.stringify(config)})`);

// One signed-in person, through the real routes.
async function person(name) {
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${name}@e2e.test`, password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie')?.match(/hh_session=[^;]+/)?.[0] || '';
  check(login.ok && cookie !== '', `${name} signs in (${login.status})`);
  const call = async (method, pathname, body) => {
    const res = await fetch(`${base}/api${pathname}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { name, cookie, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), patch: (p, b) => call('PATCH', p, b) };
}
const sellerL = await person('looker');
const sellerN = await person('neighbor');
const buyer = await person('shopper');

// ---------------------------------------------------------------------------------------------------------------------------------
// 1. Sellers type a price each way.
// ---------------------------------------------------------------------------------------------------------------------------------
const priceRow = (templateId) => localSql(`SELECT price_cents AS card, bank_price_cents AS bank, price_typed AS typed FROM catalog_templates WHERE template_id = '${templateId}'`)[0];
async function typeBankPrice(seller, item, bankCents) {
  const saved = await seller.patch(`/catalog/${item.template_id}`, { priceTyped: 'bank', bankPriceCents: bankCents });
  check(saved.status === 200, `${item.name}: a bank price of ${usd(bankCents)} is saved (${saved.status} ${JSON.stringify(saved.body?.error ?? '')})`);
  same(priceRow(item.template_id), { card: cardTotalCents(bankCents), bank: bankCents, typed: 'bank' }, `${item.name} is stored with its price in the world beside it`);
}
// A price typed in the world: $20.00 is $19.31 by bank (the design's second table).
{
  const saved = await sellerN.patch(`/catalog/${crate.template_id}`, { priceTyped: 'card', priceCents: 2000 });
  check(saved.status === 200, `the crate's price typed in the world, $20.00, is saved (${saved.status})`);
  same(priceRow(crate.template_id), { card: 2000, bank: 1931, typed: 'card' }, 'a price typed in the world keeps what was typed and stores the bank price beside it');
  const refused = await sellerN.patch(`/catalog/${crate.template_id}`, { priceTyped: 'card', priceCents: 20 });
  check(refused.status === 400 && /type the bank price instead/.test(refused.body?.error || ''), `a price in the world of 20 cents is refused with the way round it (${refused.status} ${refused.body?.error})`);
}
await typeBankPrice(sellerL, oak, 2000);
await typeBankPrice(sellerL, bench, 750);
await typeBankPrice(sellerN, planter, 1200);
await typeBankPrice(sellerN, walker, 10);
await typeBankPrice(sellerN, sway, 9);
// The crate becomes the product with shipping: $20.00 by bank and $6.00 to send it within the United States.
await typeBankPrice(sellerN, crate, 2000);
{
  const metadata = { ...JSON.parse(crate.metadata_json || '{}'), shippingZones: ['us'], shippingZoneCosts: { us: 600 } };
  const saved = await sellerN.patch(`/catalog/${crate.template_id}`, { metadata });
  check(saved.status === 200, `the crate's shipping within the United States is set to $6.00 (${saved.status} ${JSON.stringify(saved.body?.error ?? '')})`);
}
// The seed leaves the second seller's other lándlet (the avatar and the animation) in its draft only: its owner publishes it.
{
  const made = await sellerN.post(`/landlets/${walker.landlet_id}/versions`, {});
  const live = await sellerN.post(`/landlets/${walker.landlet_id}/versions/${made.body?.version?.versionId}/activate`);
  check(made.status === 201 && live.status === 200, `the second seller's other lándlet is published (${made.status}, ${live.status})`);
}

browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const pageErrors = [];
const serverFailures = []; // every 5xx a page was answered, by name (the browser's own console line for one carries no route)
// One signed-in person on a phone, with Stripe.js stubbed and answered from the fake.
async function openAs(name) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const login = await context.request.post(`${base}/api/auth/login`, { data: { email: `${name}@e2e.test`, password: PASSWORD } });
  check(login.ok(), `${name} signs in on a phone (${login.status()})`);
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(`${name}: pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(`${name}: ${msg.text()}`); });
  page.on('response', (res) => { if (res.status() >= 500) serverFailures.push(`${name}: ${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`); });
  const plan = { asked: [], webhooks: [], cardIntents: [] };
  await page.exposeFunction('__walkStripe', stripeJsAnswers({ plan, control, base }));
  await page.addInitScript(STRIPE_JS_STUB);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#account-menu-toggle').waitFor({ state: 'visible', timeout: 60000 });
  return { context, page, plan };
}
async function standOn(page, landletId, instanceIds) {
  await page.evaluate(async (id) => {
    const body = await (await fetch(`/api/landlets/${encodeURIComponent(id)}`, { credentials: 'include' })).json();
    const landlet = body.landlet || body;
    window.__testTeleportShopAvatar?.(landlet.center.x, landlet.center.y, 0);
    window.__testForceShopProximityCheck?.();
  }, landletId);
  await page.waitForFunction((ids) => ids.every((id) => (window.__testShopProductScreenPositions?.() ?? []).some((p) => p && p.instanceId === id)), instanceIds, { timeout: 90000 });
  await page.waitForTimeout(1500);
}
const cardText = (page) => page.evaluate(() => { const c = document.getElementById('product-card'); return c && !c.hidden ? c.innerText.replace(/\s+/g, ' ').trim() : ''; });
// Opens a product's card: a real touch where it is drawn, or the page's own hook if the touch misses (the card follows its product).
async function openCard(page, item) {
  if (await page.locator('#product-card-close-btn').isVisible().catch(() => false)) { await page.locator('#product-card-close-btn').click().catch(() => {}); await page.waitForTimeout(400); }
  const spot = await page.evaluate((id) => (window.__testShopProductScreenPositions?.() ?? []).find((p) => p && p.instanceId === id && p.x >= 8 && p.y >= 60 && p.x <= innerWidth - 8 && p.y <= innerHeight - 8) || null, item.instance_id);
  if (spot) { await page.touchscreen.tap(Math.round(spot.x), Math.round(spot.y)); await page.waitForTimeout(800); }
  if (!(await cardText(page)).includes(item.name)) {
    if (await page.locator('#product-card-close-btn').isVisible().catch(() => false)) { await page.locator('#product-card-close-btn').click().catch(() => {}); await page.waitForTimeout(400); }
    await waitUntil(() => page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, item.instance_id), `the card of ${item.name} opening`, 30000);
    await page.waitForTimeout(800);
  }
  return (await cardText(page)).includes(item.name);
}
const presser = (page) => async (selector) => {
  try { await page.locator(selector).first().click({ timeout: 4000 }); } catch { await page.locator(selector).first().dispatchEvent('click'); }
};

// Sell's two price boxes, on a phone: each follows the other, and the line under them says what the seller receives.
{
  const sell = await openAs('looker');
  await goToMode(sell.page, 'sell');
  const row = () => sell.page.locator('.seller-row').filter({ hasText: 'Oak Bookshelf' });
  await row().locator('.seller-row-toggle').click();
  await sell.page.waitForTimeout(300);
  await row().locator('.seller-price-toggle').click();
  await sell.page.waitForTimeout(600);
  const world = row().locator('.seller-price-input').first();
  const bank = row().locator('input[id$="-bank"]').first();
  const receives = async () => (await row().locator('.seller-price-receives').first().textContent()).replace(/\s+/g, ' ').trim();
  check(await bank.isVisible().catch(() => false), 'Edit price shows a second box, "Price by bank", beside the price in the world');
  const labels = (await row().innerText()).replace(/\s+/g, ' ');
  check(/Price in the world \(by card\)/.test(labels) && /Price by bank/.test(labels), 'the two boxes carry their words');
  await bank.fill('20.00');
  await sell.page.waitForTimeout(300);
  check(/20\.70/.test(await world.inputValue()), `typing $20.00 by bank fills the price in the world with $20.70 (${await world.inputValue()})`);
  same(await receives(), 'You receive $19.40, which is 97% of the bank price, however the shopper pays.', 'the line under the boxes for $20.00 by bank');
  await world.fill('20.00');
  await sell.page.waitForTimeout(300);
  check(/19\.31/.test(await bank.inputValue()), `typing $20.00 in the world fills the bank price with $19.31 (${await bank.inputValue()})`);
  same(await receives(), 'You receive $18.73 and part of a cent that is carried to your next sale, which is 97% of the bank price, however the shopper pays.', 'the line under the boxes for $20.00 in the world');
  await sell.context.close();
  same(priceRow(oak.template_id), { card: 2070, bank: 2000, typed: 'bank' }, 'nothing was saved from the page: the bookshelf is still $20.00 by bank');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// What one payment did, read from the order, from the fake and from the builder's balance.
// ---------------------------------------------------------------------------------------------------------------------------------
const OREGON = { name: 'Sam Shopper', line1: '12 Orchard Lane', line2: '', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US' };
const SEATTLE = { name: 'Sam Shopper', line1: '400 Pine Street', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' };
const builderUnits = () => Object.fromEntries(localSql('SELECT b.builder_id, u.username, b.higgles_balance_cents AS cents, b.higgles_fraction_units AS units FROM builders b JOIN users u ON u.user_id = b.user_id').map((r) => [r.username, r.cents * U + (r.units || 0)]));
const linesOf = (paymentIntentId) => localSql(`SELECT purchase_id, product_name, total_cents, commission_cents, card_charge_cents, bank_discount_cents, tax_cents, payment_method, seller_share_units, basket_order_id, refunded_at FROM purchases WHERE payment_intent_id = '${paymentIntentId}' ORDER BY basket_line_no, purchase_id`);
async function moneyOf(paymentIntentId) {
  const state = await fakeState();
  const pi = state.intents[paymentIntentId];
  const charge = pi?.latest_charge ? state.charges[pi.latest_charge] : null;
  const transfers = Object.values(state.transfers).filter((t) => t.transfer_group && t.transfer_group === pi?.transfer_group);
  const refunds = Object.values(state.refunds).filter((r) => r.payment_intent === paymentIntentId);
  const sent = (account) => transfers.filter((t) => t.destination === account).reduce((sum, t) => sum + t.amount, 0);
  const reversed = transfers.reduce((sum, t) => sum + (t.amount_reversed || 0), 0);
  const refunded = refunds.reduce((sum, r) => sum + r.amount, 0);
  return {
    asked: { amount: pi?.amount, by: (pi?.payment_method_types || []).join(), destination: pi?.transfer_data?.destination ?? null, fee: pi?.application_fee_amount ?? null },
    feeCents: charge?.fee ?? null, toLooker: sent(looker.account), toNeighbor: sent(neighbor.account), refunded, reversed,
    // What is left on higglehaven's side of this payment: what was charged, less Stripe's fee, less what the sellers hold, less what went back.
    leftCents: (pi?.amount ?? 0) - (charge?.fee ?? 0) - transfers.reduce((sum, t) => sum + t.amount, 0) + reversed - refunded,
  };
}
const storedFee = (basketOrderId) => localSql(`SELECT stripe_fee_cents AS fee FROM basket_orders WHERE basket_order_id = '${basketOrderId}'`)[0]?.fee ?? null;
async function finishByCard(started) {
  await ctl(`/settle/${started.paymentIntentId}`, { status: 'succeeded' });
  return buyer.post('/purchases/finalize', { paymentIntentId: started.paymentIntentId });
}
// A bank payment: confirmed (on its way), then arrived, each told to the app by a signed event, as Stripe tells it.
async function finishByBank(started) {
  let pi = await ctl(`/settle/${started.paymentIntentId}`, { status: 'processing' });
  const first = await deliverStripeEvent({ base, type: 'payment_intent.processing', object: pi, secret: WALK_WEBHOOK_SECRET });
  const waiting = linesOf(started.paymentIntentId).length;
  pi = await ctl(`/settle/${started.paymentIntentId}`, { status: 'succeeded' });
  const second = await deliverStripeEvent({ base, type: 'payment_intent.succeeded', object: pi, secret: WALK_WEBHOOK_SECRET });
  return { events: [first.status, second.status], ordersWhileOnItsWay: waiting };
}
const walked = []; // every payment, for the refunds and the table printed at the end

// ---------------------------------------------------------------------------------------------------------------------------------
// 2. One product, $20.00 by bank. By card through the page: $20.70.
// ---------------------------------------------------------------------------------------------------------------------------------
{
  const saved = await buyer.post('/addresses', { recipientName: OREGON.name, line1: OREGON.line1, line2: '', city: OREGON.city, region: OREGON.region, postalCode: OREGON.postalCode, country: OREGON.country, isDefault: true });
  check([200, 201].includes(saved.status), `the shopper keeps an Oregon address (${saved.status} ${JSON.stringify(saved.body?.error ?? '')})`);
}
let before = builderUnits();
const shop = await openAs('shopper');
const press = presser(shop.page);
await standOn(shop.page, oak.landlet_id, [oak.instance_id]);
check(await openCard(shop.page, oak), 'the bookshelf\'s card opens');
{
  const text = await cardText(shop.page);
  check(text.includes('$20.70 · $20.00 by bank'), `the card shows the price and, beside it, what it costs by bank (${text.slice(0, 120)})`);
}
await payFromCard(shop.page, press);
await shop.page.waitForSelector('#shipping-address-modal.visible', { timeout: 20000 });
await shop.page.locator('#shipping-address-continue-btn').click();
await shop.page.waitForSelector('#checkout-modal.visible', { timeout: 30000 });
await shop.page.waitForSelector('#checkout-pay-by-bank', { state: 'visible', timeout: 15000 });
same((await shop.page.textContent('#checkout-pay-by-bank')).trim(), 'Pay by bank: $20.00. You save $0.70, the part of the card companies\' charge that a card adds to this payment.', 'the sheet\'s bank row');
check(/\$20\.70/.test(await shop.page.textContent('#checkout-summary')), `the sheet names the price, $20.70 (${(await shop.page.textContent('#checkout-summary')).replace(/\s+/g, ' ').trim().slice(0, 100)})`);
await shop.page.locator('#checkout-pay-by-card').click();
await shop.page.waitForFunction(() => { const b = document.getElementById('checkout-pay-btn'); return b && !b.hidden && !b.disabled && b.offsetParent !== null; }, null, { timeout: 20000 });
await shop.page.locator('#checkout-pay-btn').click();
await waitUntil(async () => shop.plan.cardIntents.length === 1 && linesOf(shop.plan.cardIntents[0]).length === 1, 'the card payment being finished', 45000);
{
  // #5804: the cart and the card close and one confirmation says what was bought, what the card was charged and, for something shipped, its
  // delivery link. While it carries that link (shown only once) nothing else can be tapped until its Close; closing it lets the page go.
  const told = await readPurchaseConfirmation(shop.page);
  check(/^Purchase complete .+ is yours\. Your card was charged \$20\.70\. The seller has your address\. Once you receive it, confirm delivery with this link so the seller gets paid\. It is shown only once, so copy it now\. It is listed in My purchases\.$/.test(told.text), `the confirmation says what was bought, what the card was charged and what to do with the link (${told.text})`);
  check(/^https?:\/\/\S+$/.test(told.link), `the delivery link is in the confirmation, by itself (${told.link.slice(0, 60)})`);
  check(told.held === true && told.heldAfterClose === false, `while it holds the link nothing else can be tapped, and its Close lets the page go (${told.held}, ${told.heldAfterClose})`);
  check(told.cartOpen === false && told.cardOpen === false && told.noticeOpen === false, 'the cart and the card closed, and no second window follows');
}
{
  const id = shop.plan.cardIntents[0];
  const [line] = linesOf(id);
  const money = await moneyOf(id);
  same(money.asked, { amount: 2070, by: 'card', destination: null, fee: null }, 'by card the Worker asked Stripe for one charge on the platform');
  same([line.total_cents, line.card_charge_cents, line.commission_cents, line.payment_method, line.seller_share_units], [2000, 70, 60, 'card', 1940 * U], 'the order keeps the bank price, what the card added, the commission and the seller\'s exact share');
  same([money.feeCents, storedFee(line.basket_order_id)], [90, 90], 'the card companies took $0.90, and the order records the fee really taken');
  same([money.toLooker, money.toNeighbor], [1940, 0], 'the seller was sent $19.40');
  same(money.leftCents, 40, 'what is left is 40 cents: the builder\'s 20 and higglehaven\'s 20');
  same(builderUnits().looker - before.looker, 20 * U, 'the builder was credited 20 cents');
  walked.push({ what: '$20.00 by card', id, refunds: [{ purchase: line.purchase_id, seller: sellerL, back: 1980, pulled: 1940 }], leftAfterRefunds: 0 });
}
for (const selector of ['#notice-modal-ok-btn', '#notice-modal-close-btn', '#purchase-confirmation-close-btn', '#product-card-close-btn']) if (await shop.page.locator(selector).isVisible().catch(() => false)) { await press(selector); await shop.page.waitForTimeout(400); }

// By bank through the routes: $20.00.
before = builderUnits();
{
  const started = await buyer.post(`/instances/${oak.instance_id}/purchase`, { quantity: 1, shippingAddress: OREGON, paymentMethod: 'bank', idempotencyKey: 'walk-bank-1' });
  same([started.status, started.body?.chargeCents, started.body?.paymentMethod, started.body?.bankDiscountCents], [200, 2000, 'bank', 70], 'by bank the purchase starts at $20.00 and says what a card would have added');
  const done = await finishByBank(started.body);
  same(done, { events: [200, 200], ordersWhileOnItsWay: 0 }, 'the two signed events were taken, and no order existed while the money was on its way');
  const [line] = linesOf(started.body.paymentIntentId);
  const money = await moneyOf(started.body.paymentIntentId);
  same(money.asked, { amount: 2000, by: 'us_bank_account', destination: null, fee: null }, 'by bank the Worker asked Stripe for $20.00 from a bank account');
  same([line?.total_cents, line?.card_charge_cents, line?.bank_discount_cents, line?.commission_cents, line?.payment_method], [2000, 0, 70, 60, 'bank'], 'the order keeps the bank price and what paying by bank did not pay');
  same([money.feeCents, storedFee(line?.basket_order_id)], [16, 16], 'the bank cost 16 cents');
  same([money.toLooker, money.leftCents], [1940, 44], 'the seller was sent the same $19.40, and 44 cents are left: the builder\'s 20, higglehaven\'s 20, and 4 of the processing share');
  same(builderUnits().looker - before.looker, 20 * U, 'the builder was credited 20 cents');
  walked.push({ what: '$20.00 by bank', id: started.body.paymentIntentId, refunds: [{ purchase: line?.purchase_id, seller: sellerL, back: 1980, pulled: 1940 }], leftAfterRefunds: 4 });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 3. A cart of two sellers: $12.00 and $7.50 by bank. $12.54 and $7.96 in the world, $20.20 together by card, $19.50 by bank.
// ---------------------------------------------------------------------------------------------------------------------------------
before = builderUnits();
{
  const one = await buyer.post('/basket', { instanceId: planter.instance_id, quantity: 1 });
  const two = await buyer.post('/basket', { instanceId: bench.instance_id, quantity: 1 });
  check([200, 201].includes(one.status) && [200, 201].includes(two.status), `the planter and the bench go in the cart (${one.status}, ${two.status})`);
  const quote = await buyer.get('/basket/quote?priceForMe=1');
  const totals = quote.body?.totals || {};
  same([totals.totalCents, totals.oneChargeDiscountCents, totals.bankTotalCents], [2020, 30, 1950], 'the cart\'s card total, the one card charge saved and its bank total');
  // The cart on the phone says the same.
  if ((await shop.page.locator('#account-menu-toggle').getAttribute('aria-expanded')) !== 'true') { await shop.page.locator('#account-menu-toggle').click(); await shop.page.waitForTimeout(1200); }
  await press('#bud-petal-shop-basket');
  await shop.page.waitForFunction(() => /Garden Bench/.test(document.getElementById('bud-leaf-basket')?.textContent || ''), null, { timeout: 20000 }).catch(() => {});
  await shop.page.waitForTimeout(1500);
  const cart = (await shop.page.textContent('#bud-leaf-basket').catch(() => '') || '').replace(/\s+/g, ' ');
  check(/\$12\.54/.test(cart) && /\$7\.96/.test(cart) && /One card charge per payment: \u2212\$0\.30/.test(cart) && /\$20\.20/.test(cart) && /By bank \$19\.50/.test(cart), `the cart shows each line at its price in the world, the card charge saved, the card total and the bank total (${cart.slice(0, 300)})`);
  const started = await buyer.post('/basket/checkout', { paymentMethod: 'card', shippingAddress: OREGON });
  same([started.status, started.body?.totalCents, started.body?.paymentMethod], [200, 2020, 'card'], 'the cart by card starts at $20.20');
  const finished = await finishByCard(started.body);
  check(finished.status === 200, `the cart is finished (${finished.status} ${JSON.stringify(finished.body?.error ?? '')})`);
  const lines = linesOf(started.body.paymentIntentId);
  const money = await moneyOf(started.body.paymentIntentId);
  same(money.asked, { amount: 2020, by: 'card', destination: null, fee: null }, 'one card payment for the whole cart');
  same(lines.map((l) => [l.product_name, l.total_cents, l.card_charge_cents, l.commission_cents]), [['Terracotta Planter', 1200, 43, 36], ['Garden Bench', 750, 27, 23]], 'each line keeps its bank price, its part of the 70 cents a card added, and its commission');
  same([money.feeCents, storedFee(lines[0]?.basket_order_id)], [89, 89], 'the card companies took 89 cents on the one payment');
  same([money.toNeighbor, money.toLooker], [1164, 727], 'the sellers were sent $11.64 and $7.27 (of $7.275: half a cent is carried to that seller\'s next sale)');
  same(money.leftCents, 40, 'what is left is 40 cents: the builder\'s 19.5, higglehaven\'s 19.5, and the half cent carried for the seller, less nothing');
  same(builderUnits().looker - before.looker, 19.5 * U, 'the builder was credited 19.5 cents, exactly');
  walked.push({ what: 'a cart, $12.00 and $7.50', id: started.body.paymentIntentId, refunds: [{ purchase: lines[0]?.purchase_id, seller: sellerN, back: 1188, pulled: 1164 }, { purchase: lines[1]?.purchase_id, seller: sellerL, back: 743, pulled: 727 }], leftAfterRefunds: 0 });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 4. A product with shipping: $20.00 and $6.00 to send it. $26.82 by card; the seller receives 97% of the $26.00.
// ---------------------------------------------------------------------------------------------------------------------------------
before = builderUnits();
{
  const started = await buyer.post(`/instances/${crate.instance_id}/purchase`, { quantity: 1, shippingAddress: OREGON, paymentMethod: 'card', idempotencyKey: 'walk-ship-1' });
  same([started.status, started.body?.chargeCents, started.body?.shippingCents], [200, 2682, 600], 'the crate with its shipping starts at $26.82 by card');
  const finished = await finishByCard(started.body);
  check(finished.status === 200, `the crate is bought (${finished.status} ${JSON.stringify(finished.body?.error ?? '')})`);
  const [line] = linesOf(started.body.paymentIntentId);
  const money = await moneyOf(started.body.paymentIntentId);
  same([line?.total_cents, line?.card_charge_cents, line?.commission_cents], [2600, 82, 78], 'shipping is inside the bank price: $26.00, with 82 cents added by the card');
  same([money.feeCents, money.toNeighbor, money.leftCents], [108, 2522, 52], 'the card companies took $1.08, the seller was sent $25.22, and 52 cents are left: 26 and 26');
  same(builderUnits().looker - before.looker, 26 * U, 'the builder was credited 26 cents');
  walked.push({ what: '$20.00 and $6.00 shipping by card', id: started.body.paymentIntentId, refunds: [{ purchase: line?.purchase_id, seller: sellerN, back: 2574, pulled: 2522 }], leftAfterRefunds: 0 });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 5. A Washington address at 10.35%. The tax is on what the shopper pays before tax, and no share is taken on it.
// ---------------------------------------------------------------------------------------------------------------------------------
for (const way of ['card', 'bank']) {
  before = builderUnits();
  const want = way === 'card' ? { charge: 2284, tax: 214, fee: 96, left: 34, afterRefund: -6 } : { charge: 2207, tax: 207, fee: 18, left: 42, afterRefund: 2 };
  const started = await buyer.post(`/instances/${oak.instance_id}/purchase`, { quantity: 1, shippingAddress: SEATTLE, paymentMethod: way, idempotencyKey: `walk-wa-${way}` });
  same([started.status, started.body?.taxCents, started.body?.chargeCents], [200, want.tax, want.charge], `to Seattle by ${way}: the tax, and what is paid in all with it (${JSON.stringify(started.body?.error ?? '')})`);
  if (way === 'card') await finishByCard(started.body); else await finishByBank(started.body);
  const [line] = linesOf(started.body?.paymentIntentId);
  const money = await moneyOf(started.body?.paymentIntentId);
  same([money.asked.amount, line?.total_cents, line?.tax_cents, line?.commission_cents], [want.charge, 2000, want.tax, 60], `by ${way} Stripe was asked for ${usd(want.charge)}; the order keeps the $20.00 and the tax apart, and the commission is on the $20.00`);
  same([money.feeCents, money.toLooker], [want.fee, 1940], `Stripe took ${want.fee} cents (its fee is on the tax too) and the seller was sent $19.40`);
  same(money.leftCents - want.tax, want.left, `beside the ${usd(want.tax)} of tax held for the state, ${want.left} cents are left (the fee on the tax came out of higglehaven\'s share)`);
  same(builderUnits().looker - before.looker, 20 * U, 'the builder was credited 20 cents, as on any $20.00 sale');
  walked.push({ what: `$20.00 to Washington by ${way}`, id: started.body?.paymentIntentId, refunds: [{ purchase: line?.purchase_id, seller: sellerL, back: 1980 + want.tax, pulled: 1940 }], leftAfterRefunds: want.afterRefund });
}

// What the shopper reads afterwards, on the phone.
async function myPurchasesText(page) {
  for (const sel of ['#notice-modal-ok-btn', '#notice-modal-close-btn', '#purchase-confirmation-close-btn', '#product-card-close-btn']) if (await page.locator(sel).isVisible().catch(() => false)) { await presser(page)(sel); await page.waitForTimeout(400); }
  if ((await page.locator('#account-menu-toggle').getAttribute('aria-expanded')) !== 'true') { await page.locator('#account-menu-toggle').click(); await page.waitForTimeout(1200); }
  await page.locator('#my-purchases-btn').click();
  await page.waitForSelector('#my-purchases-modal.visible', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const text = (await page.textContent('#my-purchases-modal')).replace(/\s+/g, ' ').trim();
  await page.locator('#my-purchases-close-btn').click();
  await page.waitForTimeout(500);
  return text;
}
{
  const shown = await myPurchasesText(shop.page);
  check(shown.includes('$20.00 paid by bank (you saved $0.70 of the card companies\' charge)'), `My purchases words a bank payment's saving as part of the card companies' charge (${shown.slice(0, 200)})`);
  check(shown.includes('$20.70') && shown.includes('$26.82'), 'and shows a card payment at what the card was charged');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 6. A refund of each, by its seller: 99% of the bank price and all of the tax go back; the seller's transfer is pulled back.
// ---------------------------------------------------------------------------------------------------------------------------------
const builderBeforeRefunds = builderUnits();
for (const payment of walked) {
  for (const refund of payment.refunds) {
    const done = await refund.seller.post(`/purchases/${refund.purchase}/refund`);
    check(done.status === 200, `${payment.what}: the seller refunds it (${done.status} ${JSON.stringify(done.body?.error ?? '')})`);
  }
  const money = await moneyOf(payment.id);
  same([money.refunded, money.reversed], [payment.refunds.reduce((sum, r) => sum + r.back, 0), payment.refunds.reduce((sum, r) => sum + r.pulled, 0)], `${payment.what}: what went back to the shopper and what was pulled back from the sellers`);
  same(money.leftCents, payment.leftAfterRefunds, `${payment.what}: what higglehaven is left with after the refund`);
}
{
  // Every builder's share of the refunded sales is taken back: 20 + 20 + 19.5 + 26 + 20 + 20 cents.
  same(builderBeforeRefunds.looker - builderUnits().looker, 125.5 * U, 'the builder\'s 125.5 cents on these six payments were taken back, exactly');
  const shopperBuilder = localSql("SELECT b.builder_id FROM builders b JOIN users u ON u.user_id = b.user_id WHERE u.username = 'shopper'")[0]?.builder_id;
  const notices = localSql(`SELECT message FROM notifications WHERE builder_id = '${shopperBuilder}' AND message LIKE '%was refunded%' ORDER BY created_at, notification_id`).map((r) => r.message);
  check(notices.some((m) => /\$19\.80 is on its way back.*The card companies keep their charge on a refund, so \$0\.90 of what you paid does not come back\./.test(m)), `the shopper is told $19.80 comes back of the $20.70, and that the $0.90 is the card companies' (${notices[0]?.slice(0, 200)})`);
  check(notices.some((m) => /\$19\.80 is on its way back/.test(m) && !/card companies/.test(m)), 'and for the bank payment, $19.80 with no word of the card companies');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 7. The tab: a 10-cent avatar ($0.41 in the world) goes on a tab; a 9-cent animation takes it to 19 and collects 50 cents by card.
// ---------------------------------------------------------------------------------------------------------------------------------
async function saveCardInWindow(page) {
  await page.waitForSelector('#tab-card-modal.visible', { timeout: 20000 });
  await page.waitForTimeout(400);
  const agreement = (await page.textContent('#tab-card-agreement')).replace(/\s+/g, ' ').trim();
  await page.locator('#tab-card-agree').check();
  await page.waitForFunction(() => !document.getElementById('tab-card-save-btn').disabled, null, { timeout: 20000 });
  await page.locator('#tab-card-save-btn').click();
  await page.waitForSelector('#tab-card-modal:not(.visible)', { state: 'attached', timeout: 20000 });
  return agreement;
}
// #5784: the tab's door is the cart. What the shopper is told once the cart's products are theirs (#5804: the one confirmation, with the
// cart closed under it); it is then closed so the world can be touched again.
async function boughtNotice(page) {
  return (await readPurchaseConfirmation(page)).text;
}
{
  await standOn(shop.page, walker.landlet_id, [walker.instance_id, sway.instance_id]);
  let stateBefore = await fakeState();
  const paymentsBefore = Object.keys(stateBefore.intents).length;
  const transfersBefore = Object.keys(stateBefore.transfers).length;
  check(await openCard(shop.page, walker), 'the avatar\'s card opens');
  check((await cardText(shop.page)).includes('$0.41 · $0.10 on your tab'), `the card shows the price and what goes on the tab (${(await cardText(shop.page)).slice(0, 100)})`);
  let cart = await openCartFromCard(shop.page, press);
  check(cart.pay === 'Put $0.10 on my tab' && /goes on your tab at its price without the card companies' charge, and is yours at once\. Nothing is charged yet\./.test(cart.tabNote), `the cart's button says the avatar goes on the tab at its bank price (${cart.pay} | ${cart.tabNote})`);
  await press('#bud-leaf-basket .basket-pay-button');
  const agreement = await saveCardInWindow(shop.page);
  check(/goes on at its price without the card companies' charge/.test(agreement) && /past \$0\.18/.test(agreement) && /with your next payment by card/.test(agreement), `the window says the tab in the model's words (${agreement})`);
  let told = await boughtNotice(shop.page);
  check(/\$0\.10 went on your tab; nothing is charged yet\. Your tab is now \$0\.10\./.test(told), `the avatar is theirs at once, and the shopper is told what went on the tab (${told})`);
  let state = await fakeState();
  same(Object.keys(state.intents).length - paymentsBefore, 0, 'nothing was charged');
  const fronted = Object.values(state.transfers).slice(transfersBefore);
  same(fronted.map((t) => [t.amount, t.destination === neighbor.account]), [[9, true]], 'the seller was paid at the sale: 9 cents of the 9.7 owed, the rest carried');
  const mine = await buyer.get('/purchases/mine');
  same([mine.body?.tab?.state, mine.body?.tab?.owedCents, mine.body?.tab?.capCents], ['open', 10, 18], 'the server says 10 cents are on the tab, of the 18 it can hold');
  const shown = await myPurchasesText(shop.page);
  check(/On your tab · \$0\.10/.test(shown) && /past \$0\.18/.test(shown), `My purchases starts with the tab, in the model's words (${shown.slice(0, 220)})`);

  check(await openCard(shop.page, sway), 'the animation\'s card opens');
  cart = await openCartFromCard(shop.page, press);
  check(cart.pay === 'Pay $0.50' && /^This takes your tab past \$0\.18, so your saved card is charged once for what is on your tab and this cart\.$/.test(cart.tabNote), `the cart's button says the saved card is charged for the tab and the cart (${cart.pay} | ${cart.tabNote})`);
  await press('#bud-leaf-basket .basket-pay-button');
  told = await boughtNotice(shop.page);
  check(/Your saved card was charged \$0\.50 for this cart and what was on your tab\./.test(told), `the animation is theirs, and the shopper is told what the card was charged (${told})`);
  state = await fakeState();
  const collected = Object.values(state.intents).slice(paymentsBefore);
  same(collected.map((p) => [p.amount, p.status, p.payment_method_types.join()]), [[50, 'succeeded', 'card']], 'the saved card was charged 50 cents, once, for the 19 cents of bank prices');
  const sent = Object.values(state.transfers).slice(transfersBefore);
  same(sent.map((t) => [t.amount, t.destination === neighbor.account]), [[9, true], [9, true]], 'each product\'s seller was paid at its sale (9.7 and 8.73 cents owed: 18 sent, 0.43 carried)');
  const fee = state.charges[collected[0]?.latest_charge]?.fee;
  same([fee, 50 - fee - 18], [31, 1], 'the card companies took 31 cents, and one cent is left for the builder\'s and higglehaven\'s 0.19 each and the seller\'s carry');
  const after = await buyer.get('/purchases/mine');
  check(!after.body?.tab && (after.body?.purchases ?? []).filter((p) => ['Moss Walker', 'Gentle Sway'].includes(p.productName) && p.onTab !== true).length === 2, 'the server shows the two as ordinary orders and no tab');
}
await shop.context.close();

// The whole walk in one table, as it was read.
console.log('\nwhat each payment did, in cents (asked of Stripe, Stripe\'s fee, sent to sellers, back to the shopper, pulled back, left):');
for (const payment of walked) {
  const m = await moneyOf(payment.id);
  console.log(`  ${payment.what.padEnd(36)} ${String(m.asked.amount).padStart(5)} ${String(m.feeCents).padStart(4)} ${String(m.toLooker + m.toNeighbor).padStart(5)} ${String(m.refunded).padStart(5)} ${String(m.reversed).padStart(5)} ${String(m.leftCents).padStart(4)}`);
}

// Nothing left this machine, and the page logged nothing but the refusals it was shown.
const state = await fakeState();
check(state.calls.length > 0 && state.calls.every((c) => c.status < 500), `the fake answered every Stripe call (${state.calls.length} calls, ${state.calls.filter((c) => c.status >= 400).map((c) => `${c.method} ${c.path} ${c.status}`).join('; ') || 'none refused'})`);
console.log('outbound requests the faked world refused (none reach the network):', JSON.stringify([...new Set(state.refusedOutbound.map((r) => `${r.method} ${r.url}`))]));
check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');
// This walk reads the local database by hand while a page is open (the money is checked row by row, between the page's own steps), and a
// read that lands on one of the page's background requests locks the file under it: the server answers that one request 500 and says
// "database is locked" in its own output (it failed PR #5956's run that way, twice, with every money check passing). That is the walk's
// hand on the database, not the app. So a 500 is set aside only when the server's own output says the database was locked, at most one for
// each time it says so, and each is printed by name; any other 5xx, or one more than the locks account for, still fails the walk.
// (Both sentences the server has said for it; each is said once for a request that failed this way, with a held lock reproduced by hand.)
const lockedTimes = (serverLog.match(/D1_ERROR: (?:database is locked|Failed to get session commit token)/g) || []).length;
const SERVER_ERROR_LINE = /Failed to load resource: the server responded with a status of 5\d\d/;
let setAside = 0;
const errors = pageErrors.filter((text) => {
  if (/Failed to load resource: the server responded with a status of 40[1234]/.test(text)) return false;
  if (SERVER_ERROR_LINE.test(text) && setAside < lockedTimes && serverFailures.length <= lockedTimes) { setAside += 1; return false; }
  return true;
});
if (serverFailures.length) console.log(`NOTE: ${serverFailures.length} request(s) of a page were answered 5xx (${serverFailures.join('; ')}); the server's output says the database was locked ${lockedTimes} time(s) by this walk's own reads, so ${setAside} were set aside`);
console.log('page errors:', errors.length ? errors : 'none');
check(errors.length === 0, 'the page logged no errors');

console.log(failures.length ? `FAIL: fake-stripe-price-model (${failures.length} failed)` : 'PASS: fake-stripe-price-model');
await end(failures.length ? 1 : 0);
