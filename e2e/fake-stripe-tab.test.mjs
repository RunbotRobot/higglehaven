// #5135: the tab walked on a local world with Stripe faked, at phone size, through the real page.
//
// A purchase under the card minimum goes on a tab; a saved card is charged when the tab reaches the minimum. The money side is
// held by the unit suite and by e2e/tab-real-stripe.test.mjs (Stripe's test mode, through the API). What nothing else drives is
// the page: the cart's button for a cart too small for a card (#5784: the cart is the tab's door, as it is every purchase's), the
// "Small purchases" window, what is said once the product is theirs, "On your tab" in My purchases, and what a shopper meets when
// the saved card refuses. This file walks those, on the faked world of #5543 (scripts/local-fake-stripe.mjs), whose
// tab pieces (a card saved on a set-up, a payment confirmed with it off-session, a card that refuses) it also keeps from rotting:
//
//   1. A shopper puts a 30-cent avatar in their cart: the cart's button says it goes on their tab; the window, the tick, a card
//      saved, "Yours now", nothing charged, the cart empty, "On your tab" in My purchases.
//   2. They put a 25-cent animation in the cart: the button says the saved card is charged for the tab and the cart; it is, for
//      both, the seller is sent the prices less the commission, and My purchases shows two orders and no tab.
//   3. A second shopper's saved card refuses when the tab is collected: the window opens again saying so, another card is
//      saved there, the same payment goes through, and the refused card is no longer attached.
//
// No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks, and the server refuses
// every outbound request but the ones it fakes. TAB_PURCHASES_ENABLED is set for this file's own server process only; the live
// Worker's switch is not touched. Sales tax is left off here so no ZIP is asked (the taxed tab is in the files named above).
import { spawn, spawnSync, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { STRIPE_JS_STUB, stripeJsAnswers, WALK_WEBHOOK_SECRET } from '../scripts/fake-stripe-page.mjs';
import { openCartFromCard, readPurchaseConfirmation, steadyGet, pressOnce } from './helpers.mjs';
import { pageErrorsApartFromOwnLocks } from './own-database-locks.mjs';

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


// 1. The seeded world, on the plain server e2e/run-all.mjs started (the seed needs Stripe not configured), and a second shopper
// made the way scripts/live-site.mjs makes a local account (with no Stripe configured the card step is granted).
const seed = spawnSync('node', ['scripts/seed-local-world.mjs', '--url', base], { cwd: root, encoding: 'utf8', timeout: 180000 });
if (seed.status !== 0) console.log(`${seed.stdout}${seed.stderr}`);
check(seed.status === 0, 'the local world is seeded');
const SECOND = 'tabsecond';
{
  const signup = await fetch(`${base}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${SECOND}@e2e.test`, password: PASSWORD, username: SECOND, ageAttested: true }) });
  const cookie = signup.headers.get('set-cookie')?.match(/hh_session=[^;]+/)?.[0] || '';
  const cleared = await fetch(`${base}/api/auth/confirm-card`, { method: 'POST', headers: { cookie } });
  check(signup.ok && cleared.ok, `a second shopper is made and past the card step (${signup.status}, ${cleared.status})`);
}

// 2. That server is stopped, the seeded sellers get a made-up complete payout account (the fake answers for it), and the seeded
// avatar and animation are priced under the card minimum. Local database only.
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/basket-config`)), 'the plain server stopping', 20000);
await sleep(1000);
localSql("UPDATE sellers SET stripe_account_id = 'acct_walk_' || substr(seller_id, 8, 8), stripe_onboarding_status = 'complete', stripe_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'); UPDATE catalog_templates SET price_cents = 30 WHERE name = 'Moss Walker'; UPDATE catalog_templates SET price_cents = 25 WHERE name = 'Gentle Sway'; DELETE FROM rate_limit_events;");
const small = localSql("SELECT i.instance_id, i.landlet_id, t.name, t.price_cents, s.stripe_account_id FROM placed_instances i JOIN catalog_templates t ON t.template_id = i.template_id JOIN sellers s ON s.seller_id = t.seller_id WHERE t.name IN ('Moss Walker', 'Gentle Sway') ORDER BY t.name");
const sway = small.find((r) => r.name === 'Gentle Sway');
const walker = small.find((r) => r.name === 'Moss Walker');
check(Boolean(sway?.instance_id && walker?.instance_id), `the seeded avatar and animation are placed (${JSON.stringify(small)})`);

// 3. The same world again, faked, with the tab switched on for this process.
const WALK_VARS = JSON.stringify({
  STRIPE_SECRET_KEY: 'sk_test_local_fake', STRIPE_PUBLISHABLE_KEY: 'pk_test_local_fake', STRIPE_WEBHOOK_SECRET: WALK_WEBHOOK_SECRET,
  TAB_PURCHASES_ENABLED: 'true', PAYMENT_CHOICE_ENABLED: 'false', SALES_TAX_ENABLED: 'false', ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret',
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
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-tab (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-tab (${err?.stack || err})`); await end(1); });

await waitUntil(async () => (await answers(`${control}/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);
const fakeState = async () => (await fetch(`${control}/state`)).json();
const nextCardRefuses = () => fetch(`${control}/next-card`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refuses: 'card_declined' }) });

// The seed leaves the seller's second lándlet with these two products in its draft only: its owner publishes it, as a builder does.
{
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'neighbor@e2e.test', password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie')?.match(/hh_session=[^;]+/)?.[0] || '';
  const call = async (pathname, body) => { const res = await fetch(`${base}/api${pathname}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => null) }; };
  const made = await call(`/landlets/${walker.landlet_id}/versions`, {});
  const live = await call(`/landlets/${walker.landlet_id}/versions/${made.body?.version?.versionId}/activate`);
  check(made.status === 201 && live.status === 200, `the seller's lándlet is published (${made.status}, ${live.status})`);
}

browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const pageErrors = [];
const serverFailures = []; // every 5xx a page was answered, by name (the browser's own console line for one carries no route)
// One signed-in shopper on a phone, with Stripe.js stubbed and answered from the fake.
async function openAs(name) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const login = await context.request.post(`${base}/api/auth/login`, { data: { email: `${name}@e2e.test`, password: PASSWORD } });
  check(login.ok(), `${name} signs in (${login.status()})`);
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(`${name}: pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(`${name}: ${msg.text()}`); });
  page.on('response', (res) => { if (res.status() >= 500) serverFailures.push(`${name}: ${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`); });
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
  const mine = async () => (await context.request.get(`${base}/api/purchases/mine`)).json();
  return { context, page, plan, mine };
}
const cardText = (page) => page.evaluate(() => { const c = document.getElementById('product-card'); return c && !c.hidden ? c.innerText.replace(/\s+/g, ' ').trim() : ''; });
// Opens a product's card: a real touch where it is drawn, or the page's own hook if the touch misses (the card follows its product).
async function openCard(page, product) {
  if (await page.locator('#product-card-close-btn').isVisible().catch(() => false)) { await page.locator('#product-card-close-btn').click().catch(() => {}); await page.waitForTimeout(400); }
  const spot = await page.evaluate((id) => (window.__testShopProductScreenPositions?.() ?? []).find((p) => p && p.instanceId === id && p.x >= 8 && p.y >= 60 && p.x <= innerWidth - 8 && p.y <= innerHeight - 8) || null, product.instance_id);
  if (spot) { await page.touchscreen.tap(Math.round(spot.x), Math.round(spot.y)); await page.waitForTimeout(800); }
  if (!(await cardText(page)).includes(product.name)) {
    if (await page.locator('#product-card-close-btn').isVisible().catch(() => false)) { await page.locator('#product-card-close-btn').click().catch(() => {}); await page.waitForTimeout(400); }
    await waitUntil(() => page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, product.instance_id), `the card of ${product.name} opening`, 30000);
    await page.waitForTimeout(800);
  }
  return (await cardText(page)).includes(product.name);
}
async function press(page, selector) {
  await pressOnce(page, selector);
}
// The tab's window, once it is open: what it says, then the tick, the card (the stub's) and Save.
async function saveCardInWindow(page) {
  await page.waitForSelector('#tab-card-modal.visible', { timeout: 20000 });
  await page.waitForTimeout(400);
  const lead = await page.locator('#tab-card-lead').isVisible() ? (await page.textContent('#tab-card-lead')).trim() : '';
  const agreement = (await page.textContent('#tab-card-agreement')).trim();
  const saveOffBeforeTick = await page.locator('#tab-card-save-btn').isDisabled();
  await page.locator('#tab-card-agree').check();
  await page.waitForFunction(() => !document.getElementById('tab-card-save-btn').disabled, null, { timeout: 20000 });
  await page.locator('#tab-card-save-btn').click();
  await page.waitForSelector('#tab-card-modal:not(.visible)', { state: 'attached', timeout: 20000 });
  return { lead, agreement, saveOffBeforeTick };
}
// #5784: the product's card to the cart's pay button (Add to cart, Open cart), which is read before it is pressed.
const toCart = (page) => openCartFromCard(page, (selector) => press(page, selector));
const pressPay = (page) => press(page, '#bud-leaf-basket .basket-pay-button');
// What the shopper is told once the cart's products are theirs (#5804: the one confirmation, the cart closed under it), which is then
// closed so the world can be touched again. '' when none came. `empty`: the cart closed by itself and holds nothing.
async function boughtNotice(page, { wear = false } = {}) {
  const told = await readPurchaseConfirmation(page, { wear });
  const lines = told.came ? ((await (await steadyGet(page.context(), `${base}/api/basket`)).json()).lines || []).length : null;
  return { text: told.text, empty: told.came && told.cartOpen === false && lines === 0, wearOffered: told.wearOffered, wearSaid: told.wearSaid ?? '' };
}
async function myPurchasesText(page) {
  for (const sel of ['#notice-modal-ok-btn', '#purchase-confirmation-close-btn', '#product-card-close-btn']) if (await page.locator(sel).isVisible().catch(() => false)) { await press(page, sel); await page.waitForTimeout(400); }
  if ((await page.locator('#account-menu-toggle').getAttribute('aria-expanded')) !== 'true') { await page.locator('#account-menu-toggle').click(); await page.waitForTimeout(1200); }
  await page.locator('#my-purchases-btn').click();
  await page.waitForSelector('#my-purchases-modal.visible', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const text = (await page.textContent('#my-purchases-modal')).replace(/\s+/g, ' ').trim();
  await page.locator('#my-purchases-close-btn').click();
  await page.waitForTimeout(500);
  return text;
}

// 4. The first shopper: a 30-cent avatar goes on a tab.
const first = await openAs('shopper');
check(await openCard(first.page, walker), 'the avatar\'s card opens');
let cart = await toCart(first.page);
check(cart.pay === 'Put $0.30 on my tab' && /too small to charge to a card on its own, so it goes on your tab and is yours at once\. Nothing is charged yet\./.test(cart.tabNote), `the cart's button says the avatar goes on a tab (${cart.pay} | ${cart.tabNote})`);
await pressPay(first.page);
const firstWindow = await saveCardInWindow(first.page);
check(firstWindow.lead === '' && /too small to charge to a card on its own/.test(firstWindow.agreement) && /\$0\.50/.test(firstWindow.agreement) && /when you next pay for a cart by card/.test(firstWindow.agreement), `the window says what a tab is and when the card is charged (${firstWindow.agreement.slice(0, 90)}...)`);
check(firstWindow.saveOffBeforeTick, 'Save cannot be tapped before the tick');
let told = await boughtNotice(first.page, { wear: true });
check(/It went on your tab; nothing is charged yet\. Your tab is now \$0\.30\./.test(told.text) && told.empty, `the avatar is theirs at once, and the cart is empty (${told.text})`);
// #5804: the confirmation names the avatar from the order and offers to wear it at once.
check(/^Purchase complete .+ is yours\./.test(told.text) && /Wear it now, or later from Settings, on the Shop tab, under My avatars\./.test(told.text) && told.wearOffered, `the confirmation names what was bought and offers to wear it (${told.text})`);
const wornNow = (await (await steadyGet(first.page.context(), `${base}/api/builders/me/avatar`)).json()).avatar;
check(told.wearSaid === 'You are wearing it.' && Boolean(wornNow?.equippedTemplateId), `"Wear it now" puts the bought avatar on (${told.wearSaid} | ${wornNow?.equippedTemplateId})`);
let state = await fakeState();
check(Object.keys(state.paymentMethods).length === 1 && Object.keys(state.intents).length === 0, `a card is saved at the fake and nothing is charged (${Object.keys(state.paymentMethods).length} cards, ${Object.keys(state.intents).length} payments)`);
check(first.plan.asked.map((a) => a.op).join() === 'confirmSetup', `the page asked the stub to save one card (${first.plan.asked.map((a) => a.op).join()})`);
let mine = await first.mine();
check(mine.tab?.state === 'open' && mine.tab.owedCents === 30 && mine.tab.lines?.[0]?.productName === 'Moss Walker', `the server says 30 cents are on the tab (${JSON.stringify(mine.tab)})`);
let shown = await myPurchasesText(first.page);
check(/On your tab · \$0\.30/.test(shown) && /Nothing is charged yet\./.test(shown), `My purchases starts with the tab (${shown.slice(0, 160)})`);

// 5. A 25-cent animation brings the tab to the minimum: the saved card is charged for both, with no window and no sheet.
check(await openCard(first.page, sway), 'the animation\'s card opens');
cart = await toCart(first.page);
check(cart.pay === 'Pay $0.55' && /^With what is on your tab this reaches \$0\.50, so your saved card is charged once for what is on your tab and this cart\.$/.test(cart.tabNote), `the cart's button says the saved card is charged for the tab and the cart (${cart.pay} | ${cart.tabNote})`);
await pressPay(first.page);
told = await boughtNotice(first.page);
check(/Your saved card was charged for this cart and what was on your tab\./.test(told.text) && told.empty, `the animation is theirs (${told.text})`);
check(!(await first.page.locator('#tab-card-modal.visible').isVisible().catch(() => false)) && first.plan.asked.map((a) => a.op).join() === 'confirmSetup', 'the window is not shown again once a card is saved, and no sheet opened');
state = await fakeState();
let payments = Object.values(state.intents);
check(payments.length === 1 && payments[0].amount === 55 && payments[0].status === 'succeeded' && payments[0].payment_method_types.join() === 'card', `the saved card was charged 55 cents, once (${JSON.stringify(payments.map((p) => ({ amount: p.amount, status: p.status })))})`);
let transfers = Object.values(state.transfers);
const commission = localSql(`SELECT SUM(commission_cents) AS c, COUNT(*) AS n FROM purchases WHERE basket_order_id = '${payments[0]?.transfer_group}'`)[0];
check(commission.n === 2 && transfers.length === 1 && transfers[0].destination === walker.stripe_account_id && transfers[0].amount === 55 - commission.c, `the seller is sent the two prices less the commission (${JSON.stringify(transfers.map((t) => ({ amount: t.amount, to: t.destination })))}, commission ${commission.c})`);
mine = await first.mine();
check(!mine.tab && (mine.purchases ?? []).filter((p) => ['Moss Walker', 'Gentle Sway'].includes(p.productName)).length === 2, 'the server shows two orders and no tab');
shown = await myPurchasesText(first.page);
check(!/On your tab/.test(shown) && /Gentle Sway/.test(shown) && /Moss Walker/.test(shown), `My purchases shows the two orders and no tab (${shown.slice(0, 120)})`);
await first.context.close();

// 6. The second shopper saves a card that will refuse (as Stripe's own test card for that does), and puts the avatar on a tab.
await nextCardRefuses();
const second = await openAs(SECOND);
check(await openCard(second.page, walker), 'the second shopper opens the avatar\'s card');
await toCart(second.page);
await pressPay(second.page);
await saveCardInWindow(second.page);
told = await boughtNotice(second.page);
check(/went on your tab; nothing is charged yet/.test(told.text), `the avatar is theirs, on a tab (${told.text})`);
state = await fakeState();
const refusingCard = Object.values(state.paymentMethods).find((pm) => pm.refuses);
check(Boolean(refusingCard?.customer), `the card saved at the fake is one that refuses (${JSON.stringify(refusingCard && { id: refusingCard.id, refuses: refusingCard.refuses })})`);

// 7. The animation would collect the tab; the saved card refuses. The window opens again and says so; another card is saved in it
// and the same payment goes through.
check(await openCard(second.page, sway), 'the second shopper opens the animation\'s card');
await toCart(second.page);
await pressPay(second.page);
const again = await saveCardInWindow(second.page);
check(/^Your saved card didn't go through, so nothing was bought and you were not charged\. Save another card/.test(again.lead), `the window says the saved card did not go through (${again.lead})`);
told = await boughtNotice(second.page);
check(/Your saved card was charged for this cart and what was on your tab\./.test(told.text) && told.empty, `with another card saved, the animation is theirs (${told.text})`);
state = await fakeState();
payments = Object.values(state.intents);
const refused = payments.filter((p) => p.last_payment_error?.code === 'card_declined');
const paid = payments.filter((p) => p.status === 'succeeded');
check(refused.length === 1 && refused[0].status === 'canceled' && refused[0].amount === 55, `the refused payment was cancelled at the fake (${JSON.stringify(refused.map((p) => ({ amount: p.amount, status: p.status })))})`);
check(paid.length === 2 && paid[1].amount === 55, `the second card paid the 55 cents (${paid.map((p) => p.amount).join()})`);
check(state.paymentMethods[refusingCard.id].customer === null, 'the refused card is no longer attached to the shopper');
transfers = Object.values(state.transfers);
check(transfers.length === 2, `the seller is sent the second shopper's money only once it was collected (${transfers.length} transfers)`);
mine = await second.mine();
check(!mine.tab && (mine.purchases ?? []).length === 2, `the second shopper has two orders and no tab (${JSON.stringify(mine.tab ?? null)}, ${(mine.purchases ?? []).length})`);
const tabs = localSql(`SELECT state FROM purchase_tabs WHERE user_id = (SELECT user_id FROM users WHERE username = '${SECOND}')`);
check(tabs.length === 1 && tabs[0].state === 'settled', `their tab is settled (${JSON.stringify(tabs)})`);

// 8. Nothing left this machine, and the page logged only the refusal it was shown (the 402 of the card that refused).
check(state.calls.length > 0 && state.calls.every((c) => c.status < 500), `the fake answered every Stripe call (${state.calls.length} calls, ${state.calls.filter((c) => c.status >= 400).map((c) => `${c.method} ${c.path} ${c.status}`).join('; ') || 'none refused'})`);
console.log('outbound requests the faked world refused (none reach the network):', JSON.stringify(state.refusedOutbound.map((r) => `${r.method} ${r.url}`)));
check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');
// This walk reads the local database by hand between its pages' steps, with the pages open and asking who is near. A read that
// lands on one of their requests locks the file under it and the server answers that request 500: the walk's own hand, which made
// main red through the bank payment walk (#6058). Such a 500 is set aside only when the server's own output says the database was
// locked, one for each time; anything else still fails. The rule is e2e/own-database-locks.mjs.
const { errors, note: lockNote } = pageErrorsApartFromOwnLocks({ pageErrors, serverFailures, serverLog });
if (lockNote) console.log(lockNote);
console.log('page errors:', errors.length ? errors : 'none');
check(errors.length === 0, 'the page logged no errors');

console.log(failures.length ? `FAIL: fake-stripe-tab (${failures.length} failed)` : 'PASS: fake-stripe-tab');
await end(failures.length ? 1 : 0);
