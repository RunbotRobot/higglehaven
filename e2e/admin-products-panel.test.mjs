// #5287 (slice 1): the Admin Dashboard's Products panel: the rows load, each says who sells it and how many copies are placed,
// the filter narrows them, and a signed-out caller is refused. The endpoint's own contract is worker/admin-products-table.test.js.
import { chromium } from 'playwright';
import { ensureAdminSession, finish, localD1 } from './helpers.mjs';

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

// #5322: sorting by any column (a tap sorts, a second tap reverses, the sorted heading is marked) and a header that stays in view
// (the table scrolls inside a box of bounded height and its heading cells are sticky, as on the Users table).
const names = () => page.$$eval('#productsTableWrap tbody tr td:nth-child(2)', (tds) => tds.map((t) => t.textContent.trim()));
await page.click('#productsTableWrap .admin-sort[data-sort="name"]');
const asc = await names();
const ascMarked = await page.$eval('#productsTableWrap th[aria-sort]', (th) => th.getAttribute('aria-sort'));
await page.click('#productsTableWrap .admin-sort[data-sort="name"]');
const desc = await names();
const descMarked = await page.$eval('#productsTableWrap th[aria-sort]', (th) => th.getAttribute('aria-sort'));
const collate = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
console.log('a tap sorts by Product A to Z and marks it (should be true):', ascMarked === 'ascending' && asc.join('|') === [...asc].sort(collate).join('|'));
console.log('a second tap reverses it (should be true):', descMarked === 'descending' && desc.join('|') === [...asc].reverse().join('|'));
await page.click('#productsTableWrap .admin-sort[data-sort="orders"]');
const byOrders = await page.$$eval('#productsTableWrap tbody tr td:nth-child(8)', (tds) => tds.map((t) => Number(t.textContent)));
console.log('a number column starts with the largest (should be true):', byOrders.join() === [...byOrders].sort((a, b) => b - a).join());
const sticky = await page.evaluate(() => {
  const wrap = document.getElementById('productsTableWrap');
  const th = wrap.querySelector('thead th');
  return { box: getComputedStyle(wrap).overflowY === 'auto' && getComputedStyle(wrap).maxHeight !== 'none', head: getComputedStyle(th).position === 'sticky' };
});
console.log('the table scrolls in a bounded box with a sticky heading (should be true):', sticky.box && sticky.head);

// Remove: tick a product made for this test, see the confirmation name it and what goes with it, cancel (nothing changes), then confirm.
const tag = `e2erm${Date.now().toString(36)}`;
const made = await fetch(`${BASE_URL}/api/auth/admin-products`, { headers: { cookie: adminCookie } });
const before = (await made.json()).totalCount;
// A product no account owns, put in through the page's own admin fixtures is not available; use the catalog route as the admin.
const created = await fetch(`${BASE_URL}/api/catalog`, {
  method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' },
  body: JSON.stringify({ templateId: `rm-${tag}`, name: `Remove me ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 0 }),
});
console.log('a product to remove was created (should be true):', created.status === 201);
await page.click('#productsRefreshBtn');
await page.fill('#productsFilterInput', tag);
await page.waitForSelector(`#productsTableWrap tr[data-template-id="rm-${tag}"] .products-pick`, { timeout: 15000 });
console.log('Remove selected is off until a row is ticked (should be true):', await page.isDisabled('#productsRemoveBtn'));
await page.check(`#productsTableWrap tr[data-template-id="rm-${tag}"] .products-pick`);
console.log('ticking a row turns it on and counts it (should be true):', (await page.textContent('#productsRemoveBtn')).includes('(1)'));
await page.click('#productsRemoveBtn');
await page.waitForSelector('dialog.admin-confirm-dialog', { timeout: 5000 });
const dialogText = await page.textContent('dialog.admin-confirm-dialog');
console.log('the confirmation names the product (should be true):', dialogText.includes(`Remove me ${tag}`));
await page.click('dialog.admin-confirm-dialog .admin-confirm-cancel');
const stillThere = (await (await fetch(`${BASE_URL}/api/auth/admin-products`, { headers: { cookie: adminCookie } })).json()).totalCount;
console.log('cancel removes nothing (should be true):', stillThere === before + 1);
await page.click('#productsRemoveBtn');
await page.waitForSelector('dialog.admin-confirm-dialog');
await page.click('dialog.admin-confirm-dialog .admin-confirm-ok');
await page.waitForFunction(() => /Removed 1/.test(document.getElementById('productsResultLine').textContent), null, { timeout: 15000 });
const after = (await (await fetch(`${BASE_URL}/api/auth/admin-products`, { headers: { cookie: adminCookie } })).json()).totalCount;
console.log('confirming deletes it and the page says so (should be true):', after === before);

// Give to a seller: a seller made for this test, a product no account owns, the username asked for, the confirmation naming both.
const sellerName = `${tag}s`;
const signedUp = await fetch(`${BASE_URL}/api/auth/signup`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: `${sellerName}@example.com`, password: 'a fine long password', username: sellerName, ageAttested: true }),
});
const sellerCookie = (signedUp.headers.get('set-cookie') || '').split(';')[0];
// The card-or-ID step comes before anything of the world (#5150), seller profile included; Stripe is never configured here, so the simulated fallback grants it.
await fetch(`${BASE_URL}/api/auth/confirm-card`, { method: 'POST', headers: { cookie: sellerCookie } });
const sellerMe = await fetch(`${BASE_URL}/api/sellers/me`, { headers: { cookie: sellerCookie } });
await fetch(`${BASE_URL}/api/catalog`, {
  method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' },
  body: JSON.stringify({ templateId: `gv-${tag}`, name: `Give me ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 0 }),
});
localD1(`UPDATE catalog_templates SET is_test_model = 1 WHERE template_id = 'gv-${tag}'`);
await page.click('#productsRefreshBtn');
await page.fill('#productsFilterInput', `Give me ${tag}`);
await page.waitForSelector(`#productsTableWrap tr[data-template-id="gv-${tag}"] .products-give`, { timeout: 15000 });
await page.click(`#productsTableWrap tr[data-template-id="gv-${tag}"] .products-give`);
await page.fill('dialog.admin-confirm-dialog .products-give-username', sellerName);
console.log('a product with the testing mark offers to clear it, ticked (should be true):', await page.isChecked('dialog.admin-confirm-dialog .products-give-clear-mark'));
await page.click('dialog.admin-confirm-dialog:has(.products-give-username) button[type="submit"]');
await page.waitForSelector('dialog.admin-confirm-dialog[role="alertdialog"]', { timeout: 5000 });
const giveText = await page.textContent('dialog.admin-confirm-dialog[role="alertdialog"]');
console.log('the confirmation names the product and the seller (should be true):', giveText.includes(`Give me ${tag}`) && giveText.includes(sellerName));
await page.click('dialog.admin-confirm-dialog .admin-confirm-ok');
await page.waitForFunction(() => /Gave|Not given/.test(document.getElementById('productsResultLine').textContent), null, { timeout: 15000 });
const givenRow = (await (await fetch(`${BASE_URL}/api/auth/admin-products`, { headers: { cookie: adminCookie } })).json()).products.find((p) => p.templateId === `gv-${tag}`);
console.log('the table now shows that seller (should be true):', givenRow && givenRow.sellerLabel === sellerName);
console.log('and the testing mark is gone (should be true):', givenRow && givenRow.isTestModel === false);

const pass = anon.status === 401 && total > 0 && ascMarked === 'ascending' && asc.join('|') === [...asc].sort(collate).join('|') && descMarked === 'descending' && desc.join('|') === [...asc].reverse().join('|') && byOrders.join() === [...byOrders].sort((a, b) => b - a).join() && sticky.box && sticky.head && created.status === 201 && stillThere === before + 1 && after === before && sellerMe.ok && givenRow && givenRow.sellerLabel === sellerName && givenRow.isTestModel === false;
await finish(browser, { pass, label: 'Admin Products panel (#5287): rows load with a seller column, the filter narrows and clears', errors });
