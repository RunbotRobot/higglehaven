// #1928: the Admin Dashboard's Purchases (dangling-seller) panel load()
// (public/admin-dashboard.html) had no stale-response guard -- a slow
// manual Refresh click made shortly before a Mark Shipped action could
// resolve *after* that action's own internal load(), silently reverting the
// row back to its pre-action ("-") state. Same monotonic-token-guard fix
// shape as the sibling admin-dashboard-*-panel-race.test.mjs regression
// tests (#1878, #1909, #1910).
//
// Unlike those siblings, GET /api/purchases?danglingSeller=1 takes no
// distinguishing query param -- every request for this panel is identical,
// so the race here is forced by request *order* instead of by varying the
// URL: the 2nd GET fired (a manual Refresh) is delayed; the 3rd (fired by
// the Mark Shipped action's own success path) is not, so it resolves first.
//
// Seeding a real dangling-seller purchase needs a builder to claim land and
// place an instance of a seller's priced product, then purchase it (with
// simulatePaidPurchaseForTests: true for a real paymentIntentId --
// e2e/purchase-shipping.test.mjs's own recipe), then the seller deletes
// their account so the purchase's seller_id goes dangling. DELETE
// /api/sellers/:id itself refuses to delete a seller while any of their
// real-money purchases still has an unpaid balance (worker/index.js's own
// #732/#745 guard) -- by design, since this suite never configures
// STRIPE_SECRET_KEY, there's no real way through the app's own HTTP surface
// to pay that purchase out first (worker/index.js's handleSellerPayouts
// bails out at its own stripeConfigured check). worker/purchases.test.js's
// own "Seller deletion (#732)" vitest suite hits the identical wall and
// works around it with a direct `env.DB.prepare(...)` write standing in
// for what a real Stripe payout would have written; the one step below
// using `wrangler d1 execute --local` against this same e2e run's own local
// D1 is that exact workaround's equivalent from outside the Worker process
// -- paid_out_at/stripe_payout_id don't affect canMarkShipped (which this
// test still needs true) at all, only the deletion guard.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {
  launchPage, chooseIdentity, claimLandlet, ensureAdminSession, finish, emailForLabel, grantAdmin,
  openAddProductLeaf,
  localD1,
} from './helpers.mjs';
const E2E_SHIPPING_ADDRESS = { name: 'E2E Buyer', line1: '1 Test Street', line2: '', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US' };

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const LABEL = 'Purchases Panel Race Suite Tester';
const PRODUCT_NAME = 'Dangling Race Product';

// --- Seed a real dangling-seller purchase ---
const { browser: seedBrowser, page: seedPage, errors: seedErrors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(seedPage, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(seedPage);

await chooseIdentity(seedPage, { mode: 'sell', label: LABEL, isNew: true });
await seedPage.waitForSelector('#seller-modal.visible', { timeout: 10000 });
await seedPage.waitForTimeout(300);
await openAddProductLeaf(seedPage);
await seedPage.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await seedPage.fill('#upload-name', PRODUCT_NAME);
await seedPage.fill('#upload-price', '25');
await seedPage.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await seedPage.click('#upload-submit-btn');
// #2139 (sub-issue of #2138): waitForFunction's real signature is
// (pageFunction, arg, options) -- a 2-arg call with a parameterless
// pageFunction binds {timeout} to arg, not options, so both calls below
// always silently ran at Playwright's true default (30000ms) regardless
// of what was written here. Passing `null` for arg now actually honors
// the option -- set to 30000 explicitly (the value already secretly in
// effect) rather than the originally-written 20000/10000.
await seedPage.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await seedPage.waitForTimeout(300);
await seedPage.click('#upload-submit-btn');
await seedPage.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await seedPage.waitForTimeout(500);

async function fetchJson(pathAndQuery, options) {
  return seedPage.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [pathAndQuery, options]);
}

const { templates } = (await fetchJson('/api/catalog?limit=100')).body;
const template = templates.find((t) => t.name === PRODUCT_NAME);
console.log('uploaded, priced product found in catalog:', !!template);

const { builder } = (await fetchJson('/api/builders/me')).body;
const { landlets } = (await fetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`)).body;
const landlet = landlets[0];

const instanceId = `dangling-race-instance-${Date.now()}`;
await fetchJson('/api/instances', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instanceId, landletId: landlet.landletId, templateId: template.templateId, x: 0, y: 0 }),
});

// #653: the simulated path is now admin-only (this seller hasn't
// completed Stripe Connect onboarding) — grant it to this same seeding
// account rather than switching to a separate one, so this purchase
// still lands against the product/landlet it already built up under
// this session's own cookie.
await grantAdmin(emailForLabel(LABEL));

const purchased = await fetchJson(`/api/instances/${instanceId}/purchase`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ shippingAddress: E2E_SHIPPING_ADDRESS, buyerLabel: 'A Dangling-Race Shopper', simulatePaidPurchaseForTests: true }),
});
console.log('purchase created (status should be 201):', purchased.status);
console.log('purchase has a paymentIntentId (should be true):', !!purchased.body.purchase?.paymentIntentId);
const purchaseId = purchased.body.purchase?.purchaseId;

localD1(`UPDATE purchases SET paid_out_at = '2024-01-01T00:00:00.000Z', stripe_payout_id = 'po_dangling_race_test' WHERE purchase_id = '${purchaseId}'`);
console.log('stood in for a real Stripe payout on the purchase, satisfying the #732/#745 deletion guard');

const { seller } = (await fetchJson('/api/sellers/me')).body;
const deleteResult = await fetchJson(`/api/sellers/${encodeURIComponent(seller.sellerId)}`, { method: 'DELETE' });
console.log('seller self-delete status (should be 200, making seller_id dangling):', deleteResult.status);

await seedBrowser.close();

// --- The actual regression: admin dashboard's Purchases panel race ---
const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];

const sessionCookie = await ensureAdminSession(); // "hh_session=<token>"
const [, token] = sessionCookie.split('=');

const page = await browser.newPage();
page.on('pageerror', (err) => errors.push(err.message));
// The browser's own request for /favicon.ico on a page that names none shows up as a console 404; it is not ours.
page.on('console', (msg) => { if (msg.type() === 'error' && !/favicon\.ico$/.test(msg.location().url || '')) errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: token, url: BASE_URL }]);

// Delay only the *response* to the list GET made by the manual Refresh click below (`delayNextListRead` is switched on just before it): the tab's
// own loads before it and the one fired by the Mark shipped action's own success path pass straight through. It fetches the real response right away (pre-ship data,
// as a slow network would hand back) and only delays handing it to the page, so the stale answer really is stale. The single '*'
// cannot cross a '/', so this never matches the POST to /api/purchases/<id>/mark-shipped nor the one-order read.
let delayNextListRead = false;
await page.route('**/api/auth/admin-orders*', async (route) => {
  if (route.request().method() !== 'GET') {
    await route.continue();
    return;
  }
  const response = await route.fetch();
  if (delayNextListRead) {
    delayNextListRead = false;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  await route.fulfill({ response });
});

await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
// #5905 slice 3: the old Purchases (admin fallback) panel is gone; Mark shipped for a deleted seller's order lives in the Orders tab.
await page.click('button[data-panel="orders"]');
await page.check('#ordersSellerGoneInput');
await page.waitForFunction(
  (id) => document.querySelector(`tr[data-order-id="${id}"]`) != null,
  purchaseId,
  { timeout: 20000 },
);

const row = () => page.locator(`tr[data-order-id="${purchaseId}"]`);
// The State column (0-indexed 7) is the one that must not revert: the row's full text also holds the Breakdown button.
const stateCell = () => row().locator('td').nth(7);
await row().locator('.orders-open').click();
const shipBtn = () => page.locator('#ordersDetail .orders-act[data-action="mark-shipped"]');
await shipBtn().waitFor({ timeout: 20000 });
const shipBtnEnabledBefore = await shipBtn().isEnabled();
console.log('Mark shipped button enabled before any action (should be true):', shipBtnEnabledBefore);

delayNextListRead = true;
await page.click('#ordersRefreshBtn'); // this read is delayed 2s
await page.waitForTimeout(200);
await shipBtn().click(); // POST mark-shipped, then the order is re-read and the list is read again (undelayed)

await page.waitForFunction(
  (id) => {
    const r = document.querySelector(`tr[data-order-id="${id}"]`);
    const cell = r && r.querySelectorAll('td')[7];
    return !!cell && cell.textContent.includes('shipped');
  },
  purchaseId,
  { timeout: 10000 },
);
const statusTextAfterShip = await stateCell().textContent();
console.log('state cell right after marking shipped (should say shipped):', statusTextAfterShip);

// Wait out the delayed Refresh response too, and confirm it did not land late and revert the row to its pre-ship state.
await page.waitForTimeout(2200);
const statusTextFinal = await stateCell().textContent();
console.log('state cell after the stale, delayed Refresh response also lands (should still say shipped):', statusTextFinal);

const pass = !!template && purchased.status === 201 &&
  !!purchased.body.purchase?.paymentIntentId &&
  deleteResult.status === 200 &&
  shipBtnEnabledBefore &&
  statusTextAfterShip.includes('shipped') &&
  statusTextFinal.includes('shipped') &&
  seedErrors.length === 0 &&
  errors.length === 0;
await finish(browser, {
  pass,
  label: '#1928: in the admin Orders tab a stale, delayed Refresh response does not revert a fresher Mark shipped row',
  errors,
});
