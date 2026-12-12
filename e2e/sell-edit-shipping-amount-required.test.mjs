// #5282 (slice 2): the Edit shipping panel in My products keeps every place a product ships to with a stated amount. A blank box is
// refused on the panel (naming the place and "Enter 0 for free shipping"), not read as no cost; an explicit 0 is saved as 0 and
// reopens as 0.00 (stated and free), while a place that was never stated reopens empty. (The fields are drawn only while the owner's
// shipping switch is on; answered here as on.)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'EditShipAmountTester';
const PRODUCT = 'Edited Shipping Crate';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.route('**/api/shipping-config', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ costsEnabled: true }) }));
await page.goto(BASE_URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', PRODUCT);
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-shipping-summary');
await page.locator('.upload-shipping-zone', { hasText: 'United States' }).first().locator('.upload-shipping-cost').fill('4.50');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(500);

const row = () => page.locator('.seller-row').filter({ hasText: PRODUCT });
const usBox = () => row().locator('.seller-shipping-zone-label').filter({ hasText: 'United States' }).locator('.upload-shipping-cost').first();
const status = () => row().locator('.seller-domestic-only-status').first();
await row().locator('.seller-row-toggle').click();
await page.waitForTimeout(300);
await row().locator('.seller-more-settings-toggle').click();
await row().locator('button', { hasText: 'Edit shipping' }).click();
await page.waitForTimeout(300);
check(/Enter 0 for free shipping/.test((await row().locator('.seller-shipping-zone-label').filter({ hasText: 'United States' }).first().textContent()) ?? ''), 'the panel says "Enter 0 for free shipping" beside the box');
check((await usBox().inputValue()) === '4.50', 'the panel opens on the stated amount');

// A blank box is refused on the panel, and nothing is saved.
await usBox().fill('');
await row().locator('button', { hasText: 'Save shipping' }).click();
await page.waitForTimeout(500);
const refusal = (await status().textContent())?.trim() ?? '';
console.log('a blank amount is refused on the panel:', refusal);
check(/Say what shipping costs to United States/.test(refusal) && /Enter 0 for free shipping/.test(refusal), `the refusal names the place and says how to say free (${refusal})`);
let stored = (await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json())).templates.find((t) => t.name === PRODUCT);
check(JSON.stringify(stored?.metadata?.shippingZoneCosts) === '{"us":450}', `nothing was saved by the refused edit (${JSON.stringify(stored?.metadata?.shippingZoneCosts)})`);

// An explicit 0 is saved as 0 (free), and the panel then reopens as 0.00.
await usBox().fill('0');
await row().locator('button', { hasText: 'Save shipping' }).click();
await page.waitForFunction(() => Array.from(document.querySelectorAll('.seller-domestic-only-status')).some((el) => el.textContent === 'Saved.'), null, { timeout: 30000 });
stored = (await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json())).templates.find((t) => t.name === PRODUCT);
console.log('stored costs (should be {"us":0}):', JSON.stringify(stored?.metadata?.shippingZoneCosts));
check(JSON.stringify(stored?.metadata?.shippingZoneCosts) === '{"us":0}', 'an explicit 0 is stored as 0, free');
await row().locator('button', { hasText: /Edit shipping/ }).click();
await row().locator('button', { hasText: /Edit shipping/ }).click();
await page.waitForTimeout(300);
check((await usBox().inputValue()) === '0.00', `a stated 0 reopens as 0.00 (${await usBox().inputValue()})`);

await finish(browser, { pass: pass && errors.length === 0, label: '#5282: Edit shipping keeps every place it ships to with a stated amount', errors });
