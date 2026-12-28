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

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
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

const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check(overflow, 'the page does not scroll sideways on a phone');
check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
if (failed) process.exit(1);
