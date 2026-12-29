// #5272: a held sale walked on a local world with Stripe faked (the tools of #5543), so the path is walked without keys and cannot rot.
//
// With HELD_SALES_ENABLED on (for this file's own throwaway server only; the live Worker's switch is not touched), a seller who has not
// finished payout set-up still sells. The seeded shopper puts two products in one cart: the neighbor's Terracotta Planter (the neighbor
// has no payout account here: the held line) and the looker's Garden Bench (a seller with a complete account). The walk holds to the money:
//
//   1. on the page, at phone size, the held product's card offers Add to cart like any other (#5784: the card's one way to buy; there
//      is no Buy button); the cart's own button goes through the address step and the payment sheet (a card, the stub's) to an
//      order: one charge on the platform, a ledger row;
//   2. the cart is one payment on the platform; when it succeeds the bench's seller gets a Transfer from that charge and the planter's
//      seller gets none: their part is a row in the held ledger, and their Payouts read says it is waiting;
//   3. the neighbor starts set-up (an account exists, not complete): the cart's own retry of missing Transfers still sends nothing;
//   4. Stripe says the account is complete (a signed account.updated): the late Transfer pays the held line once, from the balance;
//   5. the seller refunds that order: the buyer's part goes back from the cart's charge and the seller's part is pulled back out of the
//      late Transfer.
//
// The sums are read back from the order rows, not typed here, so a change to the seed's prices or to shipping does not break the walk.
// No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks, and the server refuses every
// outbound request but the ones it fakes.
import { spawn, spawnSync, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { STRIPE_JS_STUB, stripeJsAnswers, deliverStripeEvent, WALK_WEBHOOK_SECRET } from '../scripts/fake-stripe-page.mjs';
import { payFromCard } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT || '8787';
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const controlPort = '8797';
const control = `http://127.0.0.1:${controlPort}`;
const PASSWORD = 'live-site-local-password-123'; // the seed's and live-site.mjs's local password
const ADDRESS = { name: 'Sam Shopper', line1: '12 Orchard Lane', line2: '', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US' };
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

// 1. The seeded world, on the plain server e2e/run-all.mjs started (the seed needs Stripe not configured).
const seed = spawnSync('node', ['scripts/seed-local-world.mjs', '--url', base], { cwd: root, encoding: 'utf8', timeout: 180000 });
if (seed.status !== 0) console.log(`${seed.stdout}${seed.stderr}`);
check(seed.status === 0, 'the local world is seeded');

// 2. That server is stopped (both layers, as run-all.mjs does). The looker's seller is given a made-up complete payout account, which
// the fake answers for; the neighbor's seller has none, so their products are held sales. Local database only.
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/catalog?limit=1`)), 'the plain server stopping', 20000);
await sleep(1000);
const sellerOf = (name) => `(SELECT s.seller_id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${name}@e2e.test')`;
localSql(`UPDATE sellers SET stripe_account_id = 'acct_walk_looker', stripe_onboarding_status = 'complete', stripe_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seller_id = ${sellerOf('looker')};
  UPDATE sellers SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started', stripe_updated_at = NULL WHERE seller_id = ${sellerOf('neighbor')};
  UPDATE catalog_templates SET stock_quantity = 5 WHERE name IN ('Garden Bench', 'Terracotta Planter');
  DELETE FROM basket_lines WHERE user_id = (SELECT user_id FROM users WHERE email = 'shopper@e2e.test');
  DELETE FROM rate_limit_events;`);
const placed = (name) => localSql(`SELECT i.instance_id, i.landlet_id, t.template_id, t.seller_id, t.price_cents FROM placed_instances i JOIN catalog_templates t ON t.template_id = i.template_id WHERE t.name = '${name}' ORDER BY i.instance_id LIMIT 1`)[0];
const planter = placed('Terracotta Planter');
const bench = placed('Garden Bench');
const [neighborSeller] = localSql(`SELECT seller_id, stripe_account_id, stripe_onboarding_status FROM sellers WHERE seller_id = ${sellerOf('neighbor')}`);
check(Boolean(planter?.instance_id) && Boolean(bench?.instance_id), `the seeded planter and bench are placed (${JSON.stringify({ planter, bench })})`);
check(planter?.seller_id === neighborSeller?.seller_id && neighborSeller.stripe_account_id === null, `the planter's seller has no payout account (${JSON.stringify(neighborSeller)})`);

// 3. The same world again, faked: the real Worker with Stripe answered in-process and selling before payouts switched on.
const WALK_VARS = JSON.stringify({
  STRIPE_SECRET_KEY: 'sk_test_local_fake', STRIPE_PUBLISHABLE_KEY: 'pk_test_local_fake', STRIPE_WEBHOOK_SECRET: WALK_WEBHOOK_SECRET,
  HELD_SALES_ENABLED: 'true', PAYMENT_CHOICE_ENABLED: 'false', SALES_TAX_ENABLED: 'false', ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret',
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
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-held-sale (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-held-sale (${err?.stack || err})`); await end(1); });

await waitUntil(async () => (await answers(`${control}/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);
// A control call is tried again on a dropped connection: this script blocks on local SQL for seconds at a time, and a connection that
// went stale meanwhile must not fail the walk (the control server also closes each connection, so this is the second line).
async function controlCall(pathAndQuery, init) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await (await fetch(`${control}${pathAndQuery}`, init)).json(); } catch (err) { if (attempt >= 3) throw err; await sleep(400); }
  }
}
const fakeState = () => controlCall('/state');
const settle = (id, status) => controlCall(`/settle/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) });

// 4. The seeded shopper, on a phone. The held product's card is like any other: Add to cart, which works, and no Buy button (#5784).
browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
const login = await context.request.post(`${base}/api/auth/login`, { data: { email: 'shopper@e2e.test', password: PASSWORD } });
check(login.ok(), `the seeded shopper signs in (${login.status()})`);
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(`pageerror: ${err.message}`));
page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(msg.text()); });
page.on('response', (res) => { if (res.status() >= 500) pageErrors.push(`${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`); }); // a 5xx is named, not just counted
const plan = { asked: [], webhooks: [], cardIntents: [] };
await page.exposeFunction('__walkStripe', stripeJsAnswers({ plan, control, base }));
await page.addInitScript(STRIPE_JS_STUB);
await page.goto(base, { waitUntil: 'domcontentloaded' });
await page.locator('#account-menu-toggle').waitFor({ state: 'visible', timeout: 60000 });
await page.evaluate(async (id) => {
  const body = await (await fetch(`/api/landlets/${encodeURIComponent(id)}`, { credentials: 'include' })).json();
  const landlet = body.landlet || body;
  window.__testTeleportShopAvatar?.(landlet.center.x, landlet.center.y, 0);
  window.__testForceShopProximityCheck?.();
}, planter.landlet_id);
await page.waitForFunction((id) => (window.__testShopProductScreenPositions?.() ?? []).some((p) => p && p.instanceId === id), planter.instance_id, { timeout: 90000 });
await page.waitForTimeout(1500);
const cardOpen = () => page.evaluate(() => { const c = document.getElementById('product-card'); return Boolean(c) && !c.hidden; });
const spot = await page.evaluate((id) => (window.__testShopProductScreenPositions?.() ?? []).find((p) => p && p.instanceId === id && p.x >= 8 && p.y >= 60 && p.x <= innerWidth - 8 && p.y <= innerHeight - 8) || null, planter.instance_id);
if (spot) { await page.touchscreen.tap(Math.round(spot.x), Math.round(spot.y)); await page.waitForTimeout(800); }
const cardIsThePlanter = () => page.evaluate(() => /Terracotta Planter/.test(document.getElementById('product-card-name')?.textContent || ''));
let how = 'touch';
if (!(await cardOpen()) || !(await cardIsThePlanter())) {
  how = 'hook';
  await waitUntil(() => page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, planter.instance_id), 'the planter\'s card opening', 30000);
  await page.waitForTimeout(800);
}
check((await cardOpen()) && (await cardIsThePlanter()), `the planter's card opens (${how})`);
const cardSays = await page.evaluate(() => ({
  buyButtonGone: document.getElementById('product-card-buy-btn') === null,
  cart: (document.getElementById('product-card-basket-btn')?.textContent || '').replace(/\s+/g, ' ').trim(),
  cartShown: document.getElementById('product-card-basket-btn')?.classList.contains('visible') ?? false,
  status: (document.getElementById('product-card-status')?.textContent || '').trim(),
}));
check(cardSays.cartShown && /^Add to cart/.test(cardSays.cart), `the held product's card offers Add to cart (${JSON.stringify(cardSays)})`);
check(cardSays.buyButtonGone, 'and has no Buy button (#5784)');
// A card follows its product on screen, so its button can be moving: a real click first, the button's own click if it will not hold still.
try { await page.locator('#product-card-basket-btn').click({ timeout: 4000 }); } catch { await page.locator('#product-card-basket-btn').dispatchEvent('click'); }
await waitUntil(async () => ((await (await context.request.get(`${base}/api/basket`)).json()).lines || []).some((l) => l.instanceId === planter.instance_id), 'the planter joining the cart', 15000);
check(true, 'Add to cart on the page put the held product in the cart');
// The cart of one, paid on the page: Open cart from the card, the cart's own button, the address step, the payment sheet with a card
// (no choice of bank is drawn: that switch is off here, and a held sale is card only), Pay. The stub settles the card at the fake
// and the page's own finalize call places the order.
async function press(selector) {
  try { await page.locator(selector).first().click({ timeout: 4000 }); } catch { await page.locator(selector).first().dispatchEvent('click'); }
}
if (!(await cardOpen()) || !(await cardIsThePlanter())) {
  await waitUntil(() => page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, planter.instance_id), 'the planter\'s card opening again', 30000);
  await page.waitForTimeout(800);
}
const planterOrdersBefore = ((await (await context.request.get(`${base}/api/purchases/mine`)).json()).purchases || []).filter((p) => p.productName === 'Terracotta Planter').length;
await payFromCard(page, press);
await page.waitForSelector('#shipping-address-modal.visible, #checkout-modal.visible', { timeout: 20000 });
if (await page.locator('#shipping-address-modal.visible').count()) {
  if (await page.locator('#shipping-address-line1').isVisible().catch(() => false) && !(await page.inputValue('#shipping-address-line1').catch(() => 'x'))) {
    for (const [id, value] of [['name', ADDRESS.name], ['line1', ADDRESS.line1], ['city', ADDRESS.city], ['region', ADDRESS.region], ['postal', ADDRESS.postalCode]]) {
      await page.fill(`#shipping-address-${id}`, value).catch(() => {});
    }
  }
  await page.locator('#shipping-address-continue-btn').click();
}
await page.waitForSelector('#checkout-modal.visible', { timeout: 30000 });
await page.waitForFunction(() => !document.getElementById('checkout-pay-btn').disabled, null, { timeout: 30000 });
const sheet = await page.evaluate(() => ({ pay: document.getElementById('checkout-pay-btn').textContent.trim(), bankDrawn: Boolean(document.getElementById('checkout-pay-by-bank')?.getClientRects().length) }));
check(/^Pay \$\d/.test(sheet.pay) && !sheet.bankDrawn, `the sheet asks for a card payment of the price (${JSON.stringify(sheet)})`);
await page.locator('#checkout-pay-btn').click();
await page.waitForSelector('#checkout-modal:not(.visible)', { state: 'attached', timeout: 60000 });
// The order is waited for through the shopper's own My purchases, not the local database: a local SQL read opens the same file the
// server has open, and one that lands on a request of the page's makes the server answer that request 503 (seen once in CI), which the
// page then logs. So nothing reads the database by hand until the page's errors have been judged.
await waitUntil(async () => ((await (await context.request.get(`${base}/api/purchases/mine`)).json()).purchases || []).filter((p) => p.productName === 'Terracotta Planter').length > planterOrdersBefore, 'the order of the cart of one', 30000); // the seed's own planter order is there already
for (const sel of ['#notice-modal-ok-btn', '#purchase-confirmation-close-btn', '#bud-leaf-basket .bud-leaf-close', '#product-card-close-btn']) if (await page.locator(sel).isVisible().catch(() => false)) { await press(sel); await page.waitForTimeout(300); }
// The page's part ends here: the rest is the money, asked of the routes and the database directly. Its errors are judged now.
const errors = pageErrors.filter((text) => !/Failed to load resource: the server responded with a status of 40[134]/.test(text));
console.log('page errors:', errors.length ? errors : 'none');
check(errors.length === 0, 'the page logged no errors');
const errorsAtPagePartEnd = pageErrors.length; // the page stays open; what it logs from here on is printed at the end, by name, and not judged
const [bought] = localSql(`SELECT p.purchase_id, p.payment_intent_id, p.total_cents, p.commission_cents, p.basket_order_id, l.held AS line_held FROM purchases p JOIN basket_order_lines l ON l.basket_order_id = p.basket_order_id AND l.line_no = p.basket_line_no WHERE p.template_id = '${planter.template_id}' AND p.payment_intent_id LIKE 'pi_walk_%' ORDER BY p.created_at DESC LIMIT 1`);
const boughtShare = bought.total_cents - bought.commission_cents;
let state = await fakeState();
const buyPayment = state.intents[bought.payment_intent_id];
check(buyPayment?.status === 'succeeded' && !buyPayment.transfer_data?.destination && !buyPayment.application_fee_amount && bought.line_held === 1, `the cart of one made one charge on the platform, its line sold as held (${JSON.stringify({ status: buyPayment?.status, amount: buyPayment?.amount, destination: buyPayment?.transfer_data?.destination || null, held: bought.line_held })})`);
const boughtHeld = localSql(`SELECT amount_cents, state FROM held_seller_shares WHERE purchase_id = '${bought.purchase_id}'`);
check(boughtHeld.length === 1 && boughtHeld[0].state === 'held' && boughtHeld[0].amount_cents === boughtShare, `its share is in the held ledger (${JSON.stringify(boughtHeld)}; expected ${boughtShare})`);
check(Object.values(state.transfers).length === 0, 'and nothing was transferred');

// 5. One payment for a cart of two sellers' products: the planter again (the held line) and the bench, which stands on another lándlet.
// Both join the cart through the route the page's button calls; the checkout route is then asked as the sheet asks it, and the fake
// settles the card payment and the signed event places the orders.
check((await context.request.post(`${base}/api/basket`, { data: { instanceId: planter.instance_id } })).status() === 201, 'the planter joins the cart again');
const addedBench = await context.request.post(`${base}/api/basket`, { data: { instanceId: bench.instance_id } });
check(addedBench.status() === 201, `the bench joins the cart (${addedBench.status()})`);
const quote = await (await context.request.get(`${base}/api/basket/quote`)).json();
check(quote.payable === true && (quote.lines || []).length === 2 && quote.lines.every((l) => l.status === 'ok'), `the cart is payable, both lines ok (${JSON.stringify((quote.lines || []).map((l) => [l.productName, l.status, l.message || '']))})`);

const started = await context.request.post(`${base}/api/basket/checkout`, { data: { shippingAddress: ADDRESS } });
const order = await started.json().catch(() => ({}));
check(started.status() === 200 && Boolean(order.paymentIntentId), `the cart's payment is started (${started.status()} ${JSON.stringify(order).slice(0, 200)})`);
state = await fakeState();
const payment = state.intents[order.paymentIntentId];
check(Boolean(payment) && payment.amount === order.totalCents && !payment.transfer_data?.destination && !payment.application_fee_amount, `it is one charge on the platform for the whole cart (${payment?.amount}, destination ${payment?.transfer_data?.destination || 'none'})`);
const paid = await settle(order.paymentIntentId, 'succeeded');
const delivered = await deliverStripeEvent({ base, type: 'payment_intent.succeeded', object: paid, secret: WALK_WEBHOOK_SECRET });
check(delivered.status === 200, `the signed payment_intent.succeeded event was taken (${delivered.status} ${delivered.body.slice(0, 160)})`);
const rows = localSql(`SELECT p.purchase_id, p.product_name, p.seller_id, p.total_cents, p.commission_cents, p.tax_cents, p.stripe_transfer_id, l.held AS line_held
  FROM purchases p JOIN basket_order_lines l ON l.basket_order_id = p.basket_order_id AND l.line_no = p.basket_line_no WHERE p.basket_order_id = '${order.basketOrderId}' ORDER BY p.basket_line_no`);
const planterOrder = rows.find((r) => r.product_name === 'Terracotta Planter');
const benchOrder = rows.find((r) => r.product_name === 'Garden Bench');
check(rows.length === 2 && Boolean(planterOrder) && Boolean(benchOrder), `two orders, one for each product (${JSON.stringify(rows.map((r) => [r.product_name, r.total_cents, r.commission_cents, r.line_held]))})`);
check(planterOrder?.line_held === 1 && benchOrder?.line_held === 0, 'the order\'s own lines say which was sold as held');
const planterShare = planterOrder.total_cents - planterOrder.commission_cents;
const benchShare = benchOrder.total_cents - benchOrder.commission_cents;
let held = localSql(`SELECT purchase_id, seller_id, amount_cents, state, transfer_id FROM held_seller_shares WHERE purchase_id = '${planterOrder.purchase_id}'`);
check(held.length === 1 && held[0].state === 'held' && held[0].amount_cents === planterShare && held[0].seller_id === neighborSeller.seller_id, `the planter's share is in the held ledger (${JSON.stringify(held)}; the order's total less its commission is ${planterShare})`);
check(localSql(`SELECT COUNT(*) AS n FROM held_seller_shares WHERE purchase_id = '${benchOrder.purchase_id}'`)[0].n === 0, 'the bench has no row there');
state = await fakeState();
let transfers = Object.values(state.transfers);
check(transfers.length === 1 && transfers[0].destination === 'acct_walk_looker' && transfers[0].amount === benchShare, `one Transfer: the bench's seller, their part of the charge (${JSON.stringify(transfers.map((t) => [t.destination, t.amount, t.transfer_group]))}; expected ${benchShare})`);
check(planterOrder.stripe_transfer_id === null, 'nothing was sent for the planter');

// The planter's seller is told what is waiting, on their own Payouts read.
const sellerContext = await browser.newContext();
const sellerLogin = await sellerContext.request.post(`${base}/api/auth/login`, { data: { email: 'neighbor@e2e.test', password: PASSWORD } });
check(sellerLogin.ok(), `the planter's seller signs in (${sellerLogin.status()})`);
const waiting = (await (await sellerContext.request.get(`${base}/api/sellers/me/payouts`)).json()).heldWaiting;
check(waiting?.count === 2 && waiting.cents === planterShare + boughtShare && waiting.stopped === false, `their Payouts read says what is waiting, both sales (${JSON.stringify(waiting)})`);

// 6. They start set-up: an account exists, not complete. That is all the cart's own retry of missing Transfers asks of a seller, and
// it must send nothing for a held line. The order is aged past the retry's wait so the sweep really looks at it.
localSql(`UPDATE sellers SET stripe_account_id = 'acct_walk_neighbor', stripe_onboarding_status = 'pending', stripe_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seller_id = '${neighborSeller.seller_id}';
  UPDATE purchases SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 days') WHERE basket_order_id = '${order.basketOrderId}';`);
// wrangler's own local route for the Worker's scheduled handler; the ten-minute cron is the one that runs the money sweeps.
const runCron = async () => { const res = await fetch(`http://127.0.0.1:${port}/cdn-cgi/local/scheduled?cron=${encodeURIComponent('*/10 * * * *')}`).catch(() => null); await sleep(4000); return res ? res.status : null; };
const callsBefore = (await fakeState()).calls.length;
const swept = await runCron();
state = await fakeState();
// The cron is seen to have run by something else it does: the same handler sends the seller their first reminder of what is held
// (worker/lib/held-sales-reminders.js). It asked Stripe for nothing, because the retry's own read no longer finds a held line.
const reminders = localSql(`SELECT n.message FROM notifications n JOIN builders b ON b.builder_id = n.builder_id JOIN users u ON u.user_id = b.user_id WHERE u.email = 'neighbor@e2e.test' AND n.message LIKE '%is waiting for you. Set up payouts to receive it.'`);
console.log(`NOTE: the scheduled handler, run by hand, answered ${swept}; the seller's reminder: ${JSON.stringify(reminders.map((r) => r.message))}; Stripe calls it made: ${JSON.stringify(state.calls.slice(callsBefore).map((c) => `${c.method} ${c.path.split('?')[0]}`))}`);
check(swept === 200 && reminders.length === 1, `the Worker's scheduled handler ran: it sent the seller their one reminder (${swept}, ${JSON.stringify(reminders)})`);
check(Object.values(state.transfers).length === 1, `with an account but set-up not complete, nothing more is sent (${Object.values(state.transfers).length} Transfer(s))`);

// 7. Stripe says the account is complete. The app pays what it held: one late Transfer, from the balance, in the sale's own group.
const complete = { id: 'acct_walk_neighbor', object: 'account', charges_enabled: true, payouts_enabled: true, details_submitted: true, capabilities: { transfers: 'active', card_payments: 'active' }, requirements: { currently_due: [], past_due: [], eventually_due: [], errors: [], disabled_reason: null } };
const accountEvent = await deliverStripeEvent({ base, type: 'account.updated', object: complete, secret: WALK_WEBHOOK_SECRET });
check(accountEvent.status === 200, `the signed account.updated event was taken (${accountEvent.status} ${accountEvent.body.slice(0, 160)})`);
await waitUntil(async () => Object.values((await fakeState()).transfers).length >= 3, 'the late Transfers', 20000).catch(() => {});
state = await fakeState();
transfers = Object.values(state.transfers);
const late = transfers.find((t) => t.transfer_group === `held-${planterOrder.purchase_id}`);
const lateBought = transfers.find((t) => t.transfer_group === `held-${bought.purchase_id}`);
check(transfers.length === 3 && Boolean(late) && late.destination === 'acct_walk_neighbor' && late.amount === planterShare && !late.source_transaction, `the late Transfer pays the held cart line once (${JSON.stringify(transfers.map((t) => [t.destination, t.amount, t.transfer_group, t.source_transaction || null]))})`);
check(Boolean(lateBought) && lateBought.destination === 'acct_walk_neighbor' && lateBought.amount === boughtShare, `and another pays the sale made as a cart of one (${lateBought?.amount}; expected ${boughtShare})`);
held = localSql(`SELECT state, transfer_id FROM held_seller_shares WHERE purchase_id = '${planterOrder.purchase_id}'`);
check(held[0]?.state === 'transferred' && held[0].transfer_id === late?.id, `the ledger row is closed with that Transfer (${JSON.stringify(held)})`);
// The same event again, and the cart's retry again: nothing is sent twice.
await deliverStripeEvent({ base, type: 'account.updated', object: complete, secret: WALK_WEBHOOK_SECRET });
await runCron();
check(Object.values((await fakeState()).transfers).length === 3, 'a second account event and another sweep send nothing more');
const after = (await (await sellerContext.request.get(`${base}/api/sellers/me/payouts`)).json()).heldWaiting;
check(after?.count === 0 && after.cents === 0, `nothing is waiting for the seller any more (${JSON.stringify(after)})`);

// 8. The seller refunds the order. The buyer's part goes back from the cart's charge, marked with the order; the seller's part is
// pulled back out of the late Transfer; the bench's order and its Transfer are untouched.
const refund = await sellerContext.request.post(`${base}/api/purchases/${planterOrder.purchase_id}/refund`);
check(refund.ok(), `the seller refunds the planter's order (${refund.status()} ${(await refund.text()).slice(0, 200)})`);
state = await fakeState();
const refunds = Object.values(state.refunds);
const refunded = localSql(`SELECT refunded_at, refund_gross_cents FROM purchases WHERE purchase_id = '${planterOrder.purchase_id}'`)[0];
check(refunds.length === 1 && refunds[0].payment_intent === order.paymentIntentId && refunds[0].metadata?.purchaseId === planterOrder.purchase_id && refunds[0].amount > 0 && refunds[0].amount <= planterOrder.total_cents + (planterOrder.tax_cents || 0),
  `one refund on the cart's charge, for the planter's order (${JSON.stringify(refunds.map((r) => [r.payment_intent, r.amount, r.metadata]))})`);
const reversals = state.reversals || [];
const gross = refunded?.refund_gross_cents ?? planterOrder.total_cents;
const expectedBack = gross - Math.round((planterOrder.commission_cents * gross) / planterOrder.total_cents);
check(reversals.length === 1 && reversals[0].transfer === late?.id && reversals[0].amount === Math.min(expectedBack, planterShare), `the seller's part is pulled back out of the late Transfer (${JSON.stringify(reversals.map((r) => [r.transfer, r.amount]))}; expected ${Math.min(expectedBack, planterShare)})`);
check(Boolean(refunded?.refunded_at), 'the order reads refunded');
check(localSql(`SELECT refunded_at FROM purchases WHERE purchase_id = '${benchOrder.purchase_id}'`)[0].refunded_at === null, 'the bench\'s order still stands');

// The figures of this run, printed on a pass too (run-all.mjs keeps lines that start with NOTE).
console.log(`NOTE: the cart of one charged ${buyPayment?.amount}, share held ${boughtShare}; cart charged ${order.totalCents}; bench seller sent ${benchShare} from the charge; planter share held ${planterShare}; both held shares sent by late Transfers (${lateBought?.amount}, ${late?.amount}); refund of the cart's planter to the buyer ${refunds[0]?.amount}; pulled back from its late Transfer ${reversals[0]?.amount}`);

// 9. Nothing left this machine: every Stripe call was answered by the fake, and anything else the Worker tried is listed.
check(state.calls.length > 0 && state.calls.every((c) => c.status < 500), `the fake answered every Stripe call (${state.calls.length} calls, ${state.calls.filter((c) => c.status >= 400).map((c) => `${c.method} ${c.path} ${c.status}`).join('; ') || 'none refused'})`);
console.log('outbound requests the faked world refused (none reach the network):', JSON.stringify(state.refusedOutbound.map((r) => `${r.method} ${r.url}`)));
check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');
const lateErrors = pageErrors.slice(errorsAtPagePartEnd).filter((text) => !/Failed to load resource/.test(text));
if (lateErrors.length) console.log(`NOTE: after its own part the open page logged: ${JSON.stringify(lateErrors)}`);

console.log(failures.length ? `FAIL: fake-stripe-held-sale (${failures.length} failed)` : 'PASS: fake-stripe-held-sale');
await end(failures.length ? 1 : 0);
