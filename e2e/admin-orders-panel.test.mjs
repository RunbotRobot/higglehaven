// #5905 (slice 2): the Admin Dashboard's Orders panel on a phone: the orders list, a search that narrows it, a tap that opens one order's
// breakdown in dollars (a refunded order shows what did not come back), a signed-out caller refused. The routes' own contract is
// worker/admin-orders.test.js.
import { chromium } from 'playwright';
import { ensureAdminSession, localD1 } from './helpers.mjs';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const adminCookie = await ensureAdminSession();
const [, adminToken] = adminCookie.split('=');
const stamp = Date.now().toString(36);
let failed = false;
const check = (ok, label) => { console.log(`${label} (should be true):`, ok); if (!ok) failed = true; };

check((await fetch(`${BASE_URL}/api/auth/admin-orders`)).status === 401, 'signed-out refused');

// A card order of $14.00 (price 1400 + the card's charge 61), made a few days ago, and the same kind of order refunded.
const insert = (id, code, name, refunded) => localD1(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, unit_price_cents, quantity, total_cents,
    commission_cents, builder_share_cents, platform_share_cents, card_charge_cents, product_name, seller_name, order_code, payment_intent_id, payment_method, refunded_at)
  VALUES ('${id}', 'i', 't', NULL, 1400, 1, 1400, 28, 14, 14, 61, '${name}', 'e2e seller', '${code}', 'pi_${id}', 'card', ${refunded ? `'2026-12-23T00:00:00Z'` : 'NULL'})`);
insert(`ord-${stamp}-a`, `HH-A${stamp}`.toUpperCase(), `Orders panel lamp ${stamp}`, false);
insert(`ord-${stamp}-b`, `HH-B${stamp}`.toUpperCase(), `Orders panel chair ${stamp}`, true);

// #5905 slice 2b: an order whose seller deleted their account (a seller_id that is no longer in `sellers`).
insert(`ord-${stamp}-g`, `HH-G${stamp}`.toUpperCase(), `Orders panel orphan ${stamp}`, false);
await localD1(`UPDATE purchases SET seller_id = 'gone-seller-${stamp}' WHERE purchase_id = 'ord-${stamp}-g'`);

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.on('pageerror', (err) => errors.push(err.message));
// The browser's own request for /favicon.ico on a page that names none shows up as a console 404; it is not ours.
page.on('console', (msg) => { if (msg.type() === 'error' && !/favicon\.ico$/.test(msg.location().url || '')) errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: adminToken, url: BASE_URL }]);
await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="orders"]');
await page.waitForSelector('#ordersTableWrap tbody tr', { timeout: 15000 });
const rows = () => page.$$eval('#ordersTableWrap tbody tr', (r) => r.length);
check((await rows()) >= 2 && /shown/.test(await page.textContent('#ordersStatusLine')), 'the orders are listed and the status line counts them');

await page.fill('#ordersSearchInput', `chair ${stamp}`);
await page.click('#ordersSearchBtn');
await page.waitForFunction(() => document.querySelectorAll('#ordersTableWrap tbody tr').length === 1, null, { timeout: 15000 });
check((await page.textContent('#ordersTableWrap tbody tr')).includes('refunded'), 'a search narrows the list to the one order and its state reads refunded');

await page.click('#ordersTableWrap .orders-open');
await page.waitForSelector('#ordersDetail .orders-lines', { timeout: 15000 });
const detail = await page.textContent('#ordersDetail');
check(detail.includes('What the buyer paid') && detail.includes('Charged: $14.61'), 'the breakdown says what the buyer paid, to the cent');
check(detail.includes('Where the price went') && detail.includes('These add up to the price.'), 'it says where the price went and that it adds up');
check(/Refund/.test(detail) && detail.includes('Did not come back to the buyer') && detail.includes('(worked out)'), 'a refunded order shows what did not come back, marked as worked out');

await page.fill('#ordersSearchInput', `zzz-no-such-order-${stamp}`);
await page.click('#ordersSearchBtn');
await page.waitForFunction(() => /No order matches/.test(document.getElementById('ordersStatusLine').textContent), null, { timeout: 15000 });
check((await rows()) === 0, 'a search that matches nothing says so and shows no rows');

// The orphaned order: found with the checkbox, its buttons live, Refund asks first (Cancel changes nothing), Mark shipped works.
await page.fill('#ordersSearchInput', '');
await page.check('#ordersSellerGoneInput');
await page.waitForFunction((code) => [...document.querySelectorAll('#ordersTableWrap tbody tr')].some((r) => r.textContent.includes(code)), `HH-G${stamp}`.toUpperCase(), { timeout: 15000 });
check((await page.$$eval('#ordersTableWrap tbody tr', (r) => r.every((x) => x.textContent.includes('seller account deleted')))), 'the checkbox lists only orders whose seller deleted their account');
await page.locator('#ordersTableWrap tr', { hasText: `HH-G${stamp}`.toUpperCase() }).locator('.orders-open').click();
await page.waitForSelector('#ordersDetail .orders-act[data-action="refund"]', { timeout: 15000 });
check(!(await page.locator('#ordersDetail .orders-act[data-action="refund"]').isDisabled()) && !(await page.locator('#ordersDetail .orders-act[data-action="mark-shipped"]').isDisabled()), 'both actions are live for an order that is paid, not refunded and not shipped');
await page.click('#ordersDetail .orders-act[data-action="refund"]');
await page.waitForSelector('[role="dialog"], dialog[open], .admin-confirm', { timeout: 10000 }).catch(() => {});
const asked = /cannot be undone/i.test(await page.textContent('body'));
check(asked, 'Refund asks in the app\'s own dialog first');
await page.getByRole('button', { name: /cancel/i }).first().click();
check(!/Refunded\./.test(await page.textContent('#ordersDetail')), 'cancelling the dialog refunds nothing');
await page.click('#ordersDetail .orders-act[data-action="mark-shipped"]');
await page.waitForFunction(() => /Marked shipped\./.test((document.getElementById('ordersActionStatus') || {}).textContent || ''), null, { timeout: 15000 });
check(/shipped/.test(await page.textContent('#ordersDetail')) && await page.locator('#ordersDetail .orders-act[data-action="mark-shipped"]').isDisabled(), 'Mark shipped marks it and its button goes inactive');

const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check(overflow, 'the page does not scroll sideways on a phone');
check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
if (failed) process.exit(1);
