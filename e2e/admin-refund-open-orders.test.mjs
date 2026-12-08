// #4823 (slice 2): a suspended seller with a paid, unshipped order appears in the admin dashboard's Trust & safety tab, and
// "Refund open orders" is confirmed in the same in-app dialog Refund buyers uses, naming the seller, the count and the total
// first. worker/suspended-seller-refund-orders.test.js covers the server rules; this drives the real page: the seller is
// listed, the dialog names them, Cancel leaves everything untouched, Confirm refunds the order and the seller leaves the list.
import { chromium } from 'playwright';
import { ensureAdminSession, finish, localD1 } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const stamp = Date.now().toString(36);
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

async function api(route, cookie, options = {}) {
  const response = await fetch(`${BASE_URL}/api${route}`, {
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
  });
  return { status: response.status, body: await response.json().catch(() => ({})), response };
}
async function newAccount(label) {
  const email = `${label}-${stamp}@e2e.test`;
  const signedUp = await api('/auth/signup', null, {
    method: 'POST',
    body: JSON.stringify({ email, password: 'e2e-refund-open-pass-123', username: `${label}-${stamp}`, ageAttested: true }),
  });
  const cookie = signedUp.response.headers.get('set-cookie').match(/hh_session=([^;]+)/)[0];
  await api('/auth/confirm-card', cookie, { method: 'POST' }); // #5150: the server's adult gate
  return { email, cookie };
}

const adminCookie = await ensureAdminSession();
const seller = await newAccount('ro-seller');
const buyer = await newAccount('ro-buyer');
const sellerId = (await api('/sellers/me', seller.cookie)).body.seller.sellerId;
const sellerLabel = (await api('/sellers/me', seller.cookie)).body.seller.label;
const buyerBuilderId = (await api('/builders/me', buyer.cookie)).body.builder.builderId;
localD1(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_builder_id, unit_price_cents, quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents, product_name)
  VALUES ('ro-${stamp}-1', 'ro-instance', 'ro-template', NULL, '${sellerId}', '${buyerBuilderId}', 1000, 1, 1000, 20, 10, 10, 'Open Order Thing')`);
const refundedIds = () => (localD1(`SELECT purchase_id FROM purchases WHERE seller_id = '${sellerId}' AND refunded_at IS NOT NULL`, { json: true })[0]?.results || []).map((r) => r.purchase_id);

const suspended = await api('/auth/suspend-account', adminCookie, { method: 'POST', body: JSON.stringify({ email: seller.email, reason: 'e2e: open orders' }) });
check(suspended.status === 200, `the seller is suspended (${suspended.status})`);

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const page = await browser.newPage();
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: adminCookie.split('=')[1], url: BASE_URL }]);
await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="flags"]');

const row = page.locator('#suspendedRefundsTableWrap tr[data-user-id]', { hasText: sellerLabel });
await row.waitFor({ timeout: 15000 });
check((await row.locator('td').nth(2).textContent()).trim() === '1', 'the row counts the one open order');

await row.locator('.action-refund-open-orders').click();
const dialog = page.locator('#refundBuyersDialog');
await dialog.waitFor({ state: 'visible', timeout: 10000 });
const text = (await page.textContent('#refundBuyersBody')).replace(/\s+/g, ' ').trim();
console.log('dialog:', text);
check(text.includes(sellerLabel), 'the dialog names the seller');
check(/1\s*buyer/.test(text) && text.includes('$9.90') && text.includes('$10.00'), 'the dialog names one buyer, the $9.90 refunded and the $10.00 paid');
check((await page.textContent('#refundBuyersConfirm')).includes('$9.90'), 'the confirm button carries the amount');
await page.click('#refundBuyersCancel');
check(!(await dialog.isVisible()), 'Cancel closes the dialog');
check(refundedIds().length === 0, 'Cancel refunded no one');

await row.locator('.action-refund-open-orders').click();
await dialog.waitFor({ state: 'visible', timeout: 10000 });
await page.click('#refundBuyersConfirm');
await page.waitForFunction(() => /1 order refunded/.test(document.getElementById('refundBuyersBody')?.textContent || ''), null, { timeout: 30000 });
check(refundedIds().length === 1, 'Confirm refunded the order');
const notice = (localD1(`SELECT message FROM notifications WHERE builder_id = '${buyerBuilderId}' AND message LIKE '%was refunded%'`, { json: true })[0]?.results || [])[0]?.message || '';
check(notice.includes('the seller could not ship it'), `the buyer is told why (${notice})`);
await page.click('#refundBuyersCancel'); // reads "Close" now
await page.waitForFunction((label) => ![...document.querySelectorAll('#suspendedRefundsTableWrap tr[data-user-id]')].some((r) => r.textContent.includes(label)), sellerLabel, { timeout: 10000 });
check(true, 'the seller left the list');

await finish(browser, { pass: pass && errors.length === 0, label: 'admin-refund-open-orders (#4823)', errors });
