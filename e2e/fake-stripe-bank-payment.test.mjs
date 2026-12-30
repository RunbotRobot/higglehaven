// #5543: a bank payment walked on a local world with Stripe faked, so the faked world cannot rot.
//
// scripts/local-fake-stripe.mjs runs the real Worker with every request it makes to Stripe answered by a small stateful fake
// (scripts/fake-stripe-lib.mjs); scripts/fake-stripe-page.mjs is the page's Stripe.js stub and the signed events. A session
// uses them to walk a payment path with no keys. A tool nobody runs rots (the seed's own test says the same), so this file
// uses all three the way a walk does: it seeds the local world, restarts it as a faked world with paying by bank switched on
// (on this throwaway server only), and has the seeded shopper buy one product by bank through the real page at phone size:
// the card, Buy, the address step, the payment sheet, the bank step, "on its way", then the money arriving.
//
// What it holds to is the tool, not the product: the Worker's Stripe calls were answered by the fake (the payment it asked
// for is there, a bank payment with the seller as its destination), the page's stub and the signed events moved it, the
// order is the buyer's once the money arrives, and nothing went out to the network. The sheet's words and the money figures
// are covered where they belong (e2e/checkout-pay-by-bank.test.mjs, e2e/bank-payment-real-stripe.test.mjs, the unit suite).
//
// No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks, and the server
// refuses every outbound request but the ones it fakes. PAYMENT_CHOICE_ENABLED is set for this file's own server process
// only; the live Worker's switch is not touched.
import { spawn, spawnSync, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { STRIPE_JS_STUB, stripeJsAnswers, deliverStripeEvent, WALK_WEBHOOK_SECRET } from '../scripts/fake-stripe-page.mjs';
import { payFromCard, readPurchaseConfirmation, pressOnce } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT || '8787';
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const controlPort = '8797';
const control = `http://127.0.0.1:${controlPort}`;
const PASSWORD = 'live-site-local-password-123'; // the seed's and live-site.mjs's local password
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

// 2. That server is stopped (both layers, as run-all.mjs does: wrangler restarts a workerd that is killed alone), and the two
// seeded sellers are given a made-up complete payout account, which the fake answers for. Local database only.
// (The bracket keeps pkill from matching the shell that runs it.)
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/catalog?limit=1`)), 'the plain server stopping', 20000);
await sleep(1000);
localSql("UPDATE sellers SET stripe_account_id = 'acct_walk_' || substr(seller_id, 8, 8), stripe_onboarding_status = 'complete', stripe_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'); UPDATE catalog_templates SET stock_quantity = 5 WHERE name = 'Garden Bench'; DELETE FROM rate_limit_events;");
const [bench] = localSql("SELECT i.instance_id, i.landlet_id, t.template_id, t.seller_id, t.price_cents, s.stripe_account_id FROM placed_instances i JOIN catalog_templates t ON t.template_id = i.template_id JOIN sellers s ON s.seller_id = t.seller_id WHERE t.name = 'Garden Bench' ORDER BY i.instance_id LIMIT 1");
check(Boolean(bench?.instance_id), `the seeded Garden Bench is placed (${JSON.stringify(bench)})`);

// 3. The same world again, faked: the real Worker with Stripe answered in-process and paying by bank on.
const WALK_VARS = JSON.stringify({
  STRIPE_SECRET_KEY: 'sk_test_local_fake', STRIPE_PUBLISHABLE_KEY: 'pk_test_local_fake', STRIPE_WEBHOOK_SECRET: WALK_WEBHOOK_SECRET,
  PAYMENT_CHOICE_ENABLED: 'true', SALES_TAX_ENABLED: 'false', BANK_PRICE_MODEL_ENABLED: 'false', ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret',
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
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-bank-payment (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-bank-payment (${err?.stack || err})`); await end(1); });

// (The catalog is closed to a signed-out visitor on this server, as on the live one; the checkout config is open.)
await waitUntil(async () => (await answers(`${control}/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);
const fakeState = async () => (await fetch(`${control}/state`)).json();
const settle = async (id, status) => (await fetch(`${control}/settle/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) })).json();

// 4. The seeded shopper, on a phone, with Stripe.js stubbed and answered from the fake.
browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
const login = await context.request.post(`${base}/api/auth/login`, { data: { email: 'shopper@e2e.test', password: PASSWORD } });
check(login.ok(), `the seeded shopper signs in (${login.status()})`);
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(`pageerror: ${err.message}`));
page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(msg.text()); });
const plan = { asked: [], webhooks: [], cardIntents: [] };
await page.exposeFunction('__walkStripe', stripeJsAnswers({ plan, control, base }));
await page.addInitScript(STRIPE_JS_STUB);
await page.goto(base, { waitUntil: 'domcontentloaded' });
await page.locator('#account-menu-toggle').waitFor({ state: 'visible', timeout: 60000 });

const ways = await (await context.request.get(`${base}/api/basket-config`)).json().catch(() => null);
console.log('the faked world\'s checkout config:', JSON.stringify(ways));

// Stand on the lándlet, and open the bench's card: a real touch where it is drawn, or the page's own hook if the touch misses.
await page.evaluate(async (id) => {
  const body = await (await fetch(`/api/landlets/${encodeURIComponent(id)}`, { credentials: 'include' })).json();
  const landlet = body.landlet || body;
  window.__testTeleportShopAvatar?.(landlet.center.x, landlet.center.y, 0);
  window.__testForceShopProximityCheck?.();
}, bench.landlet_id);
await page.waitForFunction((id) => (window.__testShopProductScreenPositions?.() ?? []).some((p) => p && p.instanceId === id), bench.instance_id, { timeout: 90000 });
await page.waitForTimeout(1500);
const cardOpen = () => page.evaluate(() => { const c = document.getElementById('product-card'); return Boolean(c) && !c.hidden; });
const spot = await page.evaluate((id) => (window.__testShopProductScreenPositions?.() ?? []).find((p) => p && p.instanceId === id && p.x >= 8 && p.y >= 60 && p.x <= innerWidth - 8 && p.y <= innerHeight - 8) || null, bench.instance_id);
if (spot) { await page.touchscreen.tap(Math.round(spot.x), Math.round(spot.y)); await page.waitForTimeout(800); }
let how = 'touch';
if (!(await cardOpen())) {
  how = 'hook';
  await waitUntil(() => page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, bench.instance_id), 'the bench\'s card opening', 30000);
  await page.waitForTimeout(800);
}
check(await cardOpen(), `the bench's card opens (${how})`);

// A card follows its product on screen, so its button can be moving: a real click first, the button's own click if it will not hold still.
async function press(selector) {
  await pressOnce(page, selector);
}
await payFromCard(page, press);
await page.waitForSelector('#shipping-address-modal.visible', { timeout: 20000 });
// The seeded shopper has an address from their earlier order; if the step opens empty, it is filled in.
if (await page.locator('#shipping-address-line1').isVisible().catch(() => false) && !(await page.inputValue('#shipping-address-line1').catch(() => 'x'))) {
  for (const [id, value] of [['name', 'Sam Shopper'], ['line1', '12 Orchard Lane'], ['city', 'Portland'], ['region', 'OR'], ['postal', '97201']]) {
    await page.fill(`#shipping-address-${id}`, value).catch(() => {});
  }
}
await page.locator('#shipping-address-continue-btn').click();
await page.waitForSelector('#checkout-modal.visible', { timeout: 30000 });
await page.waitForSelector('#checkout-pay-by-bank', { state: 'visible', timeout: 15000 });
const bankRow = (await page.textContent('#checkout-pay-by-bank')).trim();
check(/^Pay by bank: \$\d+\.\d\d\. You save \$\d+\.\d\d/.test(bankRow), `the sheet offers paying by bank (${bankRow})`);

await page.locator('#checkout-pay-by-bank').click();
await page.waitForSelector('#checkout-bank-name', { state: 'visible', timeout: 20000 });
await page.fill('#checkout-bank-name', 'Sam Shopper');
await page.locator('#checkout-pay-btn').click(); // "Choose your bank": Stripe's own window, which the stub answers
await page.waitForFunction(() => /Agree and pay/.test(document.getElementById('checkout-pay-btn').textContent), null, { timeout: 20000 });
await page.locator('#checkout-pay-btn').click();
// #5804: the cart closes and the one confirmation says the payment is on its way; it does not say anything is theirs yet.
const onItsWay = await readPurchaseConfirmation(page);
const closedOn = onItsWay.text;
check(/on its way/i.test(closedOn) && !/is yours|are yours/.test(closedOn), `the sheet closes on the payment being on its way, and nothing is called theirs yet (${closedOn.slice(0, 200)})`);
check(onItsWay.cartOpen === false && onItsWay.noticeOpen === false, 'the cart closed, and no second window follows');

// 5. What the fake holds: the payment the Worker asked for, moved by the page's stub and one signed event.
let state = await fakeState();
const payments = Object.values(state.intents);
const payment = payments[payments.length - 1];
check(payments.length === 1, `the Worker made one payment at the fake (${payments.length})`);
check(payment?.payment_method_types?.join() === 'us_bank_account', `it is a bank payment (${payment?.payment_method_types})`);
check(payment?.status === 'processing', `the stub's "Agree and pay" left it processing (${payment?.status})`);
// #5784: the cart takes one payment on the platform and pays each seller by a transfer afterwards, so the payment itself names no destination.
check(Boolean(payment?.transfer_group), `it is grouped for the seller's transfer (${payment?.transfer_group})`);
check(payment?.amount > 0 && payment.amount < bench.price_cents + 5000, `it carries an amount, for one bench (${payment?.amount})`);
check(plan.asked.map((a) => a.op).join() === 'retrieve,collectBank,confirmBank' || plan.asked.map((a) => a.op).join() === 'collectBank,confirmBank', `the page asked the stub for the bank steps (${plan.asked.map((a) => a.op).join()})`);
check(plan.webhooks.length === 1 && plan.webhooks[0].status === 200, `the signed payment_intent.processing event was taken (${JSON.stringify(plan.webhooks)})`);
// The page's part ends here, and its errors are judged now. The page stays open and goes on asking the server who is near; from
// here this file reads the local database by hand, a second process on the file the server has open, and a read that lands on a
// request of the page's makes the server answer it 500 ("database is locked"), which the page then logs. On main (run
// 52829138684) that was judged as the page's own error. What the page logs from here on is printed at the end, by name, and not
// judged (the same rule as the held-sale and earnings walks).
const errors = pageErrors.filter((text) => !/Failed to load resource: the server responded with a status of 40[134]/.test(text));
console.log('page errors:', errors.length ? errors : 'none');
check(errors.length === 0, 'the page logged no errors');
const errorsAtPagePartEnd = pageErrors.length;
const before = localSql(`SELECT COUNT(*) AS n FROM purchases WHERE payment_intent_id = '${payment?.id}'`)[0].n;
check(before === 0, `no order exists while the money is on its way (${before})`);

// 6. The money arrives: the fake settles it (making the seller's transfer, as Stripe does for a destination charge) and the
// signed payment_intent.succeeded event places the order.
const arrived = await settle(payment.id, 'succeeded');
const delivered = await deliverStripeEvent({ base, type: 'payment_intent.succeeded', object: arrived, secret: WALK_WEBHOOK_SECRET });
check(delivered.status === 200, `the signed payment_intent.succeeded event was taken (${delivered.status} ${delivered.body.slice(0, 120)})`);
const orders = localSql(`SELECT purchase_id, total_cents, payment_method, buyer_label FROM purchases WHERE payment_intent_id = '${payment.id}'`);
check(orders.length === 1 && orders[0].payment_method === 'bank', `one order, paid by bank (${JSON.stringify(orders)})`);
const mine = await (await context.request.get(`${base}/api/purchases/mine`)).json();
check((mine.purchases ?? []).some((p) => p.purchaseId === orders[0]?.purchase_id), 'the order is in the shopper\'s My purchases');
state = await fakeState();
const transfers = Object.values(state.transfers);
check(transfers.length === 1 && transfers[0].destination === bench.stripe_account_id && transfers[0].amount > 0 && transfers[0].amount < payment.amount, `the fake made the seller's transfer, less the platform's share (${JSON.stringify(transfers.map((t) => ({ amount: t.amount, feeBack: t.applicationFeeTakenBack, to: t.destination })))})`);

// 7. Nothing left this machine: every Stripe call was answered by the fake, and anything else the Worker tried is listed.
check(state.calls.length > 0 && state.calls.every((c) => c.status < 500), `the fake answered every Stripe call (${state.calls.length} calls, ${state.calls.filter((c) => c.status >= 400).map((c) => `${c.method} ${c.path} ${c.status}`).join('; ') || 'none refused'})`);
console.log('outbound requests the faked world refused (none reach the network):', JSON.stringify(state.refusedOutbound.map((r) => `${r.method} ${r.url}`)));
check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');
{
  const late = pageErrors.slice(errorsAtPagePartEnd);
  if (late.length) console.log(`NOTE: the page logged ${late.length} line(s) after its own part, while the database was read by hand: ${late.join(' | ')}`);
}

console.log(failures.length ? `FAIL: fake-stripe-bank-payment (${failures.length} failed)` : 'PASS: fake-stripe-bank-payment');
await end(failures.length ? 1 : 0);
