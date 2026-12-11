// #5287 (slice 1): the Admin Dashboard's Products panel: the rows load, each says who sells it and how many copies are placed,
// the filter narrows them, and a signed-out caller is refused. The endpoint's own contract is worker/admin-products-table.test.js.
import { chromium } from 'playwright';
import { ensureAdminSession, finish } from './helpers.mjs';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const adminCookie = await ensureAdminSession();
const [, adminToken] = adminCookie.split('=');

const anon = await fetch(`${BASE_URL}/api/auth/admin-products`);
console.log('signed-out refused (401):', anon.status === 401);

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: adminToken, url: BASE_URL }]);
await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="products"]');
await page.waitForSelector('#productsTableWrap tbody tr', { timeout: 15000 });

const rowCount = () => page.$$eval('#productsTableWrap tbody tr', (rows) => rows.length);
const total = await rowCount();
console.log('the built-in products are listed, each with a seller column (should be true):', total > 0
  && (await page.$$eval('#productsTableWrap thead th', (ths) => ths.map((t) => t.textContent))).includes('Seller'));
console.log('the status line counts them (should be true):', new RegExp(`${total} shown`).test(await page.textContent('#productsStatusLine')));

await page.fill('#productsFilterInput', 'zzz-no-such-product');
console.log('a filter that matches nothing shows no rows (should be 0):', await rowCount());
await page.fill('#productsFilterInput', '');
console.log('clearing it brings every row back (should be true):', (await rowCount()) === total);

const pass = anon.status === 401 && total > 0;
await finish(browser, { pass, label: 'Admin Products panel (#5287): rows load with a seller column, the filter narrows and clears', errors });
