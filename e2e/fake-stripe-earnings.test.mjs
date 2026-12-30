// #5924 (leaf 5, #5994): a seller spends their earnings on higglehaven, walked on a local world with Stripe faked, at phone size,
// through the real page and the real Worker.
//
// The unit suite (worker/earnings-checkout.test.js) holds the money to the cent, branch by branch, and the sheet's own walk
// (e2e/checkout-pay-from-earnings.test.mjs) holds the page against answers it is handed. What nothing else does is run the two together:
//
//   1. A seller with $30.00 of earnings opens a $20.00 avatar's card, adds it to the cart and presses pay. The payment sheet offers
//      "Pay from your earnings"; that row takes nothing, it opens one step with the amount, the agreement (the first time) and the button.
//      Agreed and paid: one debit of $20.00 from their own balance, the avatar's seller sent $19.40, the builder credited, the
//      confirmation says where the money came from, and the agreement is on record.
//   2. They buy a $7.50 animation the same way: no agreement is asked again, and their balance is $2.50.
//   3. A $20.00 bookshelf costs more than the $2.50 left: the row is not offered, and asking for it anyway is refused in dollars with
//      nothing taken.
//   4. With $50.00 earned, the bookshelf sent to a Washington address: the offer carries the sales tax, the debit is the price and all
//      of the tax, and the seller is still sent 97% of the price.
//   5. The bookshelf's seller refunds it: 99% of the price and all of the tax go back into the buyer's earnings balance by one Transfer,
//      the seller's share comes back by a reversal, and no card or bank refund is made.
//
// No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks, and the server refuses every
// outbound request but the ones it fakes. SELLER_SPEND_EARNINGS_ENABLED is set for this file's own server process only; the live Worker's
// switch is not touched, and switching it on there is the owner's.
import { spawn, spawnSync, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { STRIPE_JS_STUB, stripeJsAnswers, WALK_WEBHOOK_SECRET } from '../scripts/fake-stripe-page.mjs';
import { earningsPayLine, earningsTakesLine, earningsConsentText, earningsPayLabel, EARNINGS_CONSENT_VERSION } from '../shared/spend-earnings-copy.js';
import { openCartFromCard, readPurchaseConfirmation } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT || '8787';
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const controlPort = '8797';
const control = `http://127.0.0.1:${controlPort}`;
const PASSWORD = 'live-site-local-password-123'; // the seed's and live-site.mjs's local password
const SEATTLE = { name: 'Sam Shopper', line1: 'Walk One', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' };
const TAX_BPS = 1035;
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}${JSON.stringify(got) === JSON.stringify(want) ? '' : ` (expected ${JSON.stringify(want)})`}`);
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

// 1. The seeded world, on the plain server e2e/run-all.mjs started (the seed needs Stripe not configured). The seeded shopper asks for
// their seller profile once, so that they have one to give a payout account to: anyone can sell, and this one is about to have earnings.
const seed = spawnSync('node', ['scripts/seed-local-world.mjs', '--url', base], { cwd: root, encoding: 'utf8', timeout: 180000 });
if (seed.status !== 0) console.log(`${seed.stdout}${seed.stderr}`);
check(seed.status === 0, 'the local world is seeded');
{
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'shopper@e2e.test', password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie')?.match(/hh_session=[^;]+/)?.[0] || '';
  const mine = await fetch(`${base}/api/sellers/me`, { headers: { cookie } });
  check(login.ok && mine.ok, `the shopper has a seller profile (${login.status}, ${mine.status})`);
}

// 2. That server is stopped; every seller gets a made-up complete payout account (the fake answers for it), the buyer's own included;
// and the state's rate for one Seattle ZIP is stored twice, as two earlier answers would have left it, because the state's own lookup is
// an outbound request this world refuses. Local database only.
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/basket-config`)), 'the plain server stopping', 20000);
await sleep(1000);
const now = new Date();
const quarter = `${now.getUTCFullYear()}Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
localSql("UPDATE sellers SET stripe_account_id = 'acct_walk_' || substr(seller_id, 8, 8), stripe_onboarding_status = 'complete', stripe_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'); "
  + 'DELETE FROM rate_limit_events; '
  + `INSERT OR REPLACE INTO wa_sales_tax_rate_answers (address_key, quarter, zip5, location_code, rate_bps, result_code) VALUES ('walk one|seattle|98101', '${quarter}', '98101', 1726, ${TAX_BPS}, 2), ('walk two|seattle|98101', '${quarter}', '98101', 1726, ${TAX_BPS}, 2);`);
const placed = localSql("SELECT i.instance_id, i.landlet_id, t.template_id, t.name, s.stripe_account_id, s.seller_id FROM placed_instances i JOIN catalog_templates t ON t.template_id = i.template_id JOIN sellers s ON s.seller_id = t.seller_id LEFT JOIN landlets l ON l.landlet_id = i.landlet_id LEFT JOIN builders b ON b.builder_id = l.owner_builder_id LEFT JOIN users u ON u.user_id = b.user_id WHERE t.name IN ('Oak Bookshelf', 'Moss Walker', 'Gentle Sway') ORDER BY CASE WHEN u.username = 'looker' THEN 0 ELSE 1 END, i.instance_id");
const product = (name) => placed.find((row) => row.name === name);
const [oak, walker, sway] = ['Oak Bookshelf', 'Moss Walker', 'Gentle Sway'].map(product);
check([oak, walker, sway].every((p) => p?.instance_id), `the bookshelf, the avatar and the animation are placed (${placed.length} instances)`);
const [buyerRow] = localSql("SELECT s.seller_id, s.stripe_account_id AS account, u.user_id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = 'shopper@e2e.test'");
const buyerAccount = buyerRow?.account;
const oakAccount = oak.stripe_account_id;
const avatarAccount = walker.stripe_account_id;
check(Boolean(buyerAccount) && new Set([buyerAccount, oakAccount, avatarAccount]).size === 3, `three accounts: the buyer's own, the bookshelf's seller and the avatar's seller (${buyerAccount}, ${oakAccount}, ${avatarAccount})`);

// 3. The same world again, faked, as the live site stands today (paying by bank, the price model, the cart, shipping and sales tax on)
// with spending earnings switched on for this process.
const WALK_VARS = JSON.stringify({
  STRIPE_SECRET_KEY: 'sk_test_local_fake', STRIPE_PUBLISHABLE_KEY: 'pk_test_local_fake', STRIPE_WEBHOOK_SECRET: WALK_WEBHOOK_SECRET,
  PAYMENT_CHOICE_ENABLED: 'true', BANK_PRICE_MODEL_ENABLED: 'true', BASKET_CHECKOUT_ENABLED: 'true', SHIPPING_COSTS_ENABLED: 'true', SALES_TAX_ENABLED: 'true',
  SELLER_SPEND_EARNINGS_ENABLED: 'true', SELLER_PAYOUT_SCHEDULE_ENABLED: 'false', DISPUTE_COST_TO_SELLER_ENABLED: 'false',
  SHOP_INSTANCES_CACHE_TTL_S: '0', ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret',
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
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-earnings (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-earnings (${err?.stack || err})`); await end(1); });

await waitUntil(async () => (await answers(`${control}/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);
const fakeState = async () => (await fetch(`${control}/state`)).json();
const ctl = async (pathname, body) => (await fetch(`${control}${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
const setBalance = (account, available) => ctl('/account-balance', { account, available });

// One signed-in person, through the real routes.
async function person(name) {
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${name}@e2e.test`, password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie')?.match(/hh_session=[^;]+/)?.[0] || '';
  check(login.ok && cookie !== '', `${name} signs in (${login.status})`);
  const call = async (method, pathname, body) => {
    const res = await fetch(`${base}/api${pathname}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { name, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), patch: (p, b) => call('PATCH', p, b) };
}
const sellerL = await person('looker');
const sellerN = await person('neighbor');
const buyer = await person('shopper');
for (const [seller, item, bankCents] of [[sellerL, oak, 2000], [sellerN, walker, 2000], [sellerN, sway, 750]]) {
  const saved = await seller.patch(`/catalog/${item.template_id}`, { priceTyped: 'bank', bankPriceCents: bankCents });
  check(saved.status === 200, `${item.name}: a bank price of $${(bankCents / 100).toFixed(2)} is saved (${saved.status} ${JSON.stringify(saved.body?.error ?? '')})`);
}
// The seed leaves the second seller's other lándlet (the avatar and the animation) in its draft only: its owner publishes it.
{
  const made = await sellerN.post(`/landlets/${walker.landlet_id}/versions`, {});
  const live = await sellerN.post(`/landlets/${walker.landlet_id}/versions/${made.body?.version?.versionId}/activate`);
  check(made.status === 201 && live.status === 200, `the avatar's lándlet is published (${made.status}, ${live.status})`);
}
// The buyer has an address on file outside Washington, so the sheet asks no ZIP and a digital product carries no sales tax (the taxed
// leg below names its own address).
{
  const saved = await buyer.post('/addresses', { recipientName: 'Sam Shopper', line1: '12 Orchard Lane', line2: '', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US', isDefault: true });
  check([200, 201].includes(saved.status), `the buyer has an Oregon address on file (${saved.status} ${JSON.stringify(saved.body?.error ?? '')})`);
}
// Every account the walk follows is given a balance, so the fake keeps its books: the buyer's $30.00 of earnings, the two sellers nothing.
await setBalance(buyerAccount, 3000);
await setBalance(oakAccount, 0);
await setBalance(avatarAccount, 0);

browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const pageErrors = [];
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
{
  const login = await context.request.post(`${base}/api/auth/login`, { data: { email: 'shopper@e2e.test', password: PASSWORD } });
  check(login.ok(), `the buyer signs in on a phone (${login.status()})`);
}
const page = await context.newPage();
page.on('pageerror', (err) => pageErrors.push(`pageerror: ${err.message}`));
page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(msg.text()); });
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
}, walker.landlet_id);
await page.waitForFunction((ids) => ids.every((id) => (window.__testShopProductScreenPositions?.() ?? []).some((p) => p && p.instanceId === id)), [walker.instance_id, sway.instance_id], { timeout: 90000 });
await page.waitForTimeout(1500);

const cardText = () => page.evaluate(() => { const c = document.getElementById('product-card'); return c && !c.hidden ? c.innerText.replace(/\s+/g, ' ').trim() : ''; });
async function press(selector) {
  try { await page.locator(selector).first().click({ timeout: 4000 }); } catch { await page.locator(selector).first().dispatchEvent('click'); }
}
// Opens a product's card: a real touch where it is drawn, or the page's own hook if the touch misses (the card follows its product).
async function openCard(item) {
  for (const sel of ['#purchase-confirmation-close-btn', '#product-card-close-btn']) if (await page.locator(sel).isVisible().catch(() => false)) { await press(sel); await page.waitForTimeout(400); }
  const spot = await page.evaluate((id) => (window.__testShopProductScreenPositions?.() ?? []).find((p) => p && p.instanceId === id && p.x >= 8 && p.y >= 60 && p.x <= innerWidth - 8 && p.y <= innerHeight - 8) || null, item.instance_id);
  if (spot) { await page.touchscreen.tap(Math.round(spot.x), Math.round(spot.y)); await page.waitForTimeout(800); }
  if (!(await cardText()).includes(item.name)) {
    if (await page.locator('#product-card-close-btn').isVisible().catch(() => false)) { await press('#product-card-close-btn'); await page.waitForTimeout(400); }
    await waitUntil(() => page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, item.instance_id), `the card of ${item.name} opening`, 30000);
    await page.waitForTimeout(800);
  }
  return (await cardText()).includes(item.name);
}
const shown = (selector) => page.evaluate((sel) => { const el = document.querySelector(sel); return !!el && !el.hidden && el.getClientRects().length > 0; }, selector);
const textOf = (selector) => page.evaluate((sel) => (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim(), selector);
// From an open card to the payment sheet's rows, then the earnings row and its step. Answers what each part said before paying.
async function payFromEarningsOnThePage(item) {
  check(await openCard(item), `${item.name}: its card opens`);
  await openCartFromCard(page, press);
  await press('#bud-leaf-basket .basket-pay-button');
  await page.waitForSelector('#checkout-modal.visible', { timeout: 30000 });
  await page.waitForFunction(() => { const row = document.getElementById('checkout-pay-by-earnings'); return row && !row.hidden && !row.disabled; }, null, { timeout: 30000 });
  const rows = { card: await shown('#checkout-pay-by-card'), bank: await shown('#checkout-pay-by-bank'), earnings: await textOf('#checkout-pay-by-earnings') };
  const debitsBeforeTheStep = (await fakeState()).accountDebits.length;
  await press('#checkout-pay-by-earnings');
  await page.waitForFunction(() => { const part = document.getElementById('checkout-earnings'); return part && !part.hidden; }, null, { timeout: 15000 });
  const step = {
    takes: await textOf('#checkout-earnings-takes'),
    consentShown: await shown('#checkout-earnings-consent'),
    consent: await textOf('#checkout-earnings-consent'),
    button: await textOf('#checkout-pay-btn'),
    // Choosing the row took nothing: the step only says what the button will do.
    takenByTheRow: (await fakeState()).accountDebits.length - debitsBeforeTheStep,
  };
  await press('#checkout-pay-btn');
  const told = await readPurchaseConfirmation(page);
  return { rows, step, told };
}
const order = () => localSql(`SELECT basket_order_id, status, payment_method, total_cents, earnings_account_id, payment_intent_id FROM basket_orders WHERE user_id = '${buyerRow.user_id}' ORDER BY created_at DESC LIMIT 1`)[0];
const linesOf = (basketOrderId) => localSql(`SELECT purchase_id, total_cents, tax_cents, commission_cents, payment_method, stripe_transfer_id, refunded_at, refunded_amount_cents FROM purchases WHERE basket_order_id = '${basketOrderId}'`);
const sentTo = (state, account) => Object.values(state.transfers).filter((t) => t.destination === account);

// ---------------------------------------------------------------------------------------------------------------------------------
// 1. The $20.00 avatar, from $30.00 of earnings, with the agreement.
// ---------------------------------------------------------------------------------------------------------------------------------
{
  const walked = await payFromEarningsOnThePage(walker);
  check(walked.rows.card && walked.rows.bank, 'the sheet still offers a card and a bank beside it');
  same(walked.rows.earnings, earningsPayLine(2000, 3000), 'the row says what it costs and what there is to spend');
  same(walked.step.takes, earningsTakesLine(2000, 3000), 'the step says what the button takes');
  check(walked.step.consentShown && walked.step.consent === earningsConsentText(), `the agreement is shown the first time, word for word (${walked.step.consent.slice(0, 60)}...)`);
  same(walked.step.button, earningsPayLabel(2000, { agreeing: true }), 'the button agrees and pays');
  same(walked.step.takenByTheRow, 0, 'choosing the row took nothing');
  check(walked.told.came && /You paid \$20\.00 from your earnings\. No card or bank was charged\./.test(walked.told.text), `the confirmation says where the money came from (${walked.told.text})`);
  const state = await fakeState();
  same(state.accountDebits.map((d) => [d.account, d.amount, d.fee]), [[buyerAccount, 2000, 30]], 'one debit of $20.00 from the buyer\'s own account, costing the platform $0.30');
  same(state.accountBalances[buyerAccount], 1000, 'the buyer has $10.00 of earnings left');
  same(sentTo(state, avatarAccount).map((t) => t.amount), [1940], 'the avatar\'s seller is sent $19.40');
  same(Object.keys(state.intents).length, 0, 'no card or bank payment was made');
  // What the database holds for this order is read after the page's part (below): a local SQL read opens the file the server has open,
  // and one that lands on a request of the page's makes the server answer that request 503, which the page then logs (seen once in CI
  // on this file's first runs, and before that on e2e/fake-stripe-held-sale.test.mjs).
  const mine = (await buyer.get('/purchases/mine')).body?.purchases || [];
  check(mine.some((p) => p.productName === 'Moss Walker' && !p.refundedAt), 'My purchases has the avatar');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 2. The $7.50 animation: no agreement is asked again.
// ---------------------------------------------------------------------------------------------------------------------------------
{
  const walked = await payFromEarningsOnThePage(sway);
  same(walked.rows.earnings, earningsPayLine(750, 1000), 'the row says $7.50 of the $10.00 left');
  check(!walked.step.consentShown, 'the agreement is not shown a second time');
  same(walked.step.button, earningsPayLabel(750), 'the button only pays');
  check(walked.told.came && /You paid \$7\.50 from your earnings/.test(walked.told.text), `the confirmation says so (${walked.told.text})`);
  const state = await fakeState();
  same(state.accountDebits.map((d) => d.amount), [2000, 750], 'a second debit, of $7.50');
  same(state.accountBalances[buyerAccount], 250, 'the buyer has $2.50 left');
  // 97% of $7.50 is $7.275: the seller's shares are kept exactly and each Transfer is the whole cents owed so far, so this one is 727 or 728.
  const sent = sentTo(state, avatarAccount).map((t) => t.amount).sort((x, y) => x - y);
  check(sent.length === 2 && sent[1] === 1940 && [727, 728].includes(sent[0]), `the animation's seller is sent 97% of $7.50 (${JSON.stringify(sent)})`);
}
// The page's part ends here, and its errors are judged now. The page stays open; what it logs from here on, while this file reads and
// writes the local database by hand, is printed at the end by name and not judged.
check(pageErrors.length === 0, `the page raised no error (${pageErrors.join(' | ') || 'none'})`);
const errorsAtPagePartEnd = pageErrors.length;
{
  const debits = (await fakeState()).accountDebits;
  const [made] = localSql(`SELECT basket_order_id, status, payment_method, total_cents, earnings_account_id, payment_intent_id FROM basket_orders WHERE user_id = '${buyerRow.user_id}' AND total_cents = 2000 ORDER BY created_at LIMIT 1`);
  same([made?.status, made?.payment_method, made?.total_cents, made?.earnings_account_id, made?.payment_intent_id], ['paid', 'bank', 2000, buyerAccount, debits[0]?.id], 'the avatar\'s order is paid, priced as by bank, and names the account and the debit');
  same(linesOf(made?.basket_order_id).map((l) => [l.total_cents, l.commission_cents, l.payment_method, Boolean(l.stripe_transfer_id)]), [[2000, 60, 'bank', true]], 'its line is an ordinary order with its Transfer');
  same(localSql(`SELECT wording_version AS v, stripe_account_id AS a FROM seller_spend_consents WHERE user_id = '${buyerRow.user_id}'`), [{ v: EARNINGS_CONSENT_VERSION, a: buyerAccount }], 'the agreement is on record, to the wording that was shown');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 3. The $20.00 bookshelf costs more than the $2.50 left.
// ---------------------------------------------------------------------------------------------------------------------------------
{
  const added = await buyer.post('/basket', { instanceId: oak.instance_id, quantity: 1 });
  check([200, 201].includes(added.status), `the bookshelf goes in the cart (${added.status})`);
  const ways = await buyer.post('/basket/pay-ways', { shippingAddress: SEATTLE });
  const tax = Math.round((2000 * TAX_BPS) / 10000);
  same([ways.status, ways.body?.earnings?.offered, ways.body?.earnings?.totalCents, ways.body?.earnings?.taxCents, ways.body?.earnings?.spendableCents], [200, false, 2000 + tax, tax, 250], 'the earnings way is not offered, and says the total with its tax and what there is');
  const refused = await buyer.post('/basket/checkout', { paymentMethod: 'earnings', shippingAddress: SEATTLE });
  check(refused.status === 409 && refused.body?.code === 'earnings_short', `asking for it anyway is refused (${refused.status} ${refused.body?.code} ${refused.body?.error})`);
  same((await fakeState()).accountDebits.length, 2, 'nothing more was taken');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 4. With $50.00 earned, the bookshelf to a Washington address: the tax is in the debit and in nobody's share.
// ---------------------------------------------------------------------------------------------------------------------------------
const tax = Math.round((2000 * TAX_BPS) / 10000); // $2.07
let taxedOrder = null;
{
  await setBalance(buyerAccount, 5000);
  const ways = await buyer.post('/basket/pay-ways', { shippingAddress: SEATTLE });
  same([ways.body?.earnings?.offered, ways.body?.earnings?.totalCents, ways.body?.earnings?.taxCents, ways.body?.bank?.taxCents], [true, 2000 + tax, tax, tax], 'the offer carries the total and its own sales tax, the same as the bank\'s');
  const paid = await buyer.post('/basket/checkout', { paymentMethod: 'earnings', shippingAddress: SEATTLE });
  same([paid.status, paid.body?.paidFromEarnings, paid.body?.totalCents], [200, true, 2000 + tax], 'the cart is paid from earnings for the price and the tax');
  const state = await fakeState();
  same(state.accountDebits.at(-1)?.amount, 2000 + tax, 'the debit is the price and all of the tax');
  same(state.accountBalances[buyerAccount], 5000 - 2000 - tax, 'the buyer\'s balance fell by exactly that');
  same(sentTo(state, oakAccount).map((t) => t.amount), [1940], 'the bookshelf\'s seller is sent 97% of the price, and none of the tax');
  taxedOrder = order();
  same(linesOf(taxedOrder.basket_order_id).map((l) => [l.total_cents, l.tax_cents, l.commission_cents]), [[2000, tax, 60]], 'the line keeps the price, the tax beside it, and the commission on the price alone');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 5. The seller refunds it: back into the buyer's earnings, 99% of the price and all of the tax.
// ---------------------------------------------------------------------------------------------------------------------------------
{
  const [line] = linesOf(taxedOrder.basket_order_id);
  const before = await fakeState();
  const refunded = await sellerL.post(`/purchases/${line.purchase_id}/refund`, {});
  check(refunded.status === 200 && Boolean(refunded.body?.purchase?.refundedAt), `the seller's refund goes through (${refunded.status} ${JSON.stringify(refunded.body?.error ?? '')})`);
  const state = await fakeState();
  const back = sentTo(state, buyerAccount);
  same(back.map((t) => t.amount), [1980 + tax], 'one Transfer back to the buyer\'s own account: 99% of the price and all of the tax');
  same(state.accountBalances[buyerAccount] - before.accountBalances[buyerAccount], 1980 + tax, 'the buyer\'s earnings balance rose by that');
  const sale = sentTo(state, oakAccount)[0];
  same(state.reversals.filter((r) => r.transfer === sale.id).map((r) => r.amount), [1940], 'the seller\'s share came back by one reversal');
  same([Object.keys(state.refunds).length, Object.keys(state.intents).length], [0, 0], 'no card or bank refund was made, and no card or bank payment exists');
  const again = await sellerL.post(`/purchases/${line.purchase_id}/refund`, {});
  same([again.status, sentTo(await fakeState(), buyerAccount).length], [409, 1], 'asked a second time it is refused and nothing more moves');
}

// 6. Nothing left this machine.
{
  const state = await fakeState();
  const refused = state.calls.filter((c) => c.status >= 400).map((c) => `${c.method} ${c.path.split('?')[0]} ${c.status}`);
  check(state.calls.length > 0 && state.calls.every((c) => c.status < 500) && refused.length === 0, `the fake answered every Stripe call and refused none (${refused.join('; ') || 'none'})`);
  check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');
}

{
  const late = pageErrors.slice(errorsAtPagePartEnd);
  if (late.length) console.log(`NOTE: the page logged ${late.length} line(s) after its own part, while the database was read by hand: ${late.join(' | ')}`);
}

console.log(failures.length ? `FAIL: fake-stripe-earnings (${failures.length} failed)` : 'PASS: fake-stripe-earnings');
await end(failures.length ? 1 : 0);
