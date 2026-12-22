// #5494: the payout form's "What will you sell?" starts filled from the products the seller has prepared, and the seller can change it.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, openAddProductLeaf, openPayoutsLeaf, finish } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Payout Prefill Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.click('#seller-close-btn');
await openAddProductLeaf(page);
await page.fill('#upload-name', 'Clay Crate');
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await page.waitForTimeout(1500);

await page.route('**/api/sellers/me/stripe-account*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: false, status: 'not_started', requirementsCurrentlyDue: [] }) }));
await page.route('**/api/sellers/me/payouts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 0, heldCents: 0, nextEligibleAt: null }) }));
await openPayoutsLeaf(page);
await page.waitForSelector('#bud-leaf-payouts .payout-open', { timeout: 30000 });
await page.locator('#bud-leaf-payouts .payout-open').click();
const field = page.locator('#bud-leaf-payouts label', { hasText: 'What will you sell?' }).locator('input').first();
await page.waitForFunction(() => [...document.querySelectorAll('#bud-leaf-payouts label')].some((l) => l.textContent.includes('What will you sell?') && l.querySelector('input')?.value), null, { timeout: 15000 }).catch(() => {});
const value = await field.inputValue();
console.log('the box starts as the prepared product name (should be "Clay Crate"):', JSON.stringify(value));
await finish(browser, { pass: value === 'Clay Crate', label: '#5494: What will you sell? is prefilled from the seller\'s prepared products', errors });
