// #5282: while shipping amounts are on, the Add a product step will not let a seller leave "Shipping cost, $" blank: the box starts
// empty with "Enter 0 for free shipping" beside it, a blank box is refused on the step that holds it (naming the place), and an
// explicit 0 passes and is stored as 0 (free), not as nothing. (The fields are drawn only while the owner's shipping switch is on;
// answered here as on.)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'ShipAmountTester';
const PRODUCT = 'Free Shipping Crate';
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

const us = page.locator('.upload-shipping-zone', { hasText: 'United States' }).first();
check((await us.locator('.upload-shipping-cost').inputValue()) === '', 'the amount box starts empty (no value that reads as a number)');
check(/Enter 0 for free shipping/.test((await us.textContent()) ?? ''), 'the helper line says "Enter 0 for free shipping"');

await page.click('#upload-submit-btn');
await page.waitForTimeout(500);
const blankRefusal = (await page.locator('#upload-status').textContent())?.trim() ?? '';
console.log('a blank amount is refused on the step:', blankRefusal);
check(/Say what shipping costs to United States/.test(blankRefusal) && /Enter 0 for free shipping/.test(blankRefusal), `the refusal names the place and says how to say free (${blankRefusal})`);
check(await page.locator('#upload-step-dimensions').isHidden(), 'the seller is still on the step that holds the box');

await us.locator('.upload-shipping-cost').fill('0');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(500);
const { templates } = await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json());
const stored = templates.find((t) => t.name === PRODUCT);
console.log('stored costs (should be {"us":0}):', JSON.stringify(stored?.metadata?.shippingZoneCosts));
check(JSON.stringify(stored?.metadata?.shippingZoneCosts) === '{"us":0}', 'an explicit 0 is stored as 0, free');

await finish(browser, { pass, label: '#5282: a shipping amount is required (0 is how free is said) in the Add a product step', errors });
