// #4816: a product's settings (shipping zones, returns policy, digital good, flooring, ...) live in one metadata object, and
// each Save sends the whole object it built from what the page last read. A seller with the product open on a phone and a laptop
// who saves the shipping zones on one and the returns policy on the other (still showing the old settings) used to have the second
// save put the first one's zones back to what the stale page remembered: a silent loss. Each save now starts from the product as
// the server holds it, so the second keeps the first. "The other device" here is a direct PATCH while this page stays open.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Two Devices Seller';
const PRODUCT = 'Two Devices Crate';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', PRODUCT);
await page.fill('#upload-price', '12');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 60000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 60000 });
await page.waitForTimeout(500);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const readTemplate = () => page.evaluate(async (name) => {
  const res = await fetch('/api/catalog?limit=100');
  return (await res.json()).templates.find((t) => t.name === name);
}, PRODUCT);

const row = () => page.locator('.seller-row').filter({ hasText: PRODUCT });
await row().locator('.seller-row-toggle').click();
await page.waitForTimeout(300);

// This page has read the product with no shipping zones. Open the returns policy and tick "not accepted", but do not save yet.
await row().locator('button', { hasText: 'Edit returns policy' }).click();
await page.waitForTimeout(300);
await row().locator('.seller-no-returns-checkbox-label input').check();

// "The other device": the shipping zones are saved there while this page still shows the old settings.
const before = await readTemplate();
const other = await page.evaluate(async (id) => {
  const res = await fetch(`/api/catalog/${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ metadata: { shippingZones: ['us', 'ca'] } }),
  });
  return res.status;
}, before.templateId);
check(other === 200, `the other device saved the shipping zones (status ${other})`);

// Now this (stale) page saves the returns policy.
await row().locator('button', { hasText: 'Save returns policy' }).click();
await page.waitForFunction(
  () => Array.from(document.querySelectorAll('.seller-no-returns-status')).some((el) => el.textContent === 'Saved.'),
  null,
  { timeout: 30000 },
);
const after = await readTemplate();
console.log('after the stale page saved its returns policy, metadata:', JSON.stringify(after?.metadata));
check(after?.metadata?.noReturns === true, 'the returns policy this page saved is there');
check(JSON.stringify(after?.metadata?.shippingZones) === JSON.stringify(['us', 'ca']), `the shipping zones the other device saved were kept (got ${JSON.stringify(after?.metadata?.shippingZones)})`);

await finish(browser, { pass: pass && errors.length === 0, label: '#4816: a stale page saving one setting keeps the settings another device saved', errors });
