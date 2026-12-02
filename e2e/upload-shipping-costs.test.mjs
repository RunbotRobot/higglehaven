// #4812 (part of #4394): a cost per shipping zone in the upload wizard, drawn and stored only while the server says a stored cost can be
// charged (GET /api/shipping-config, #4603 slice 5; answered here as the owner's switch being on). Off, the wizard has no cost field at all (covered by upload-shipping-zones.test.mjs).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Upload Costs Tester';
const PRODUCT = 'Costed Crate';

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
await page.click('#upload-shipping-summary');
const costFields = await page.locator('#upload-shipping-zones .upload-shipping-cost').count();
console.log('one cost field per zone, and four more for the opt-in regions, while the switch is on (should be 12):', costFields);
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);

// Not an amount: refused on this step, naming the format.
await page.locator('.upload-shipping-zone', { hasText: 'United States' }).first().locator('.upload-shipping-cost').fill('abc');
await page.click('#upload-submit-btn');
await page.waitForTimeout(500);
const refusal = (await page.locator('#upload-status').textContent())?.trim();
console.log('a non-amount is refused (should mention dollars):', refusal);

await page.locator('.upload-shipping-zone', { hasText: 'United States' }).first().locator('.upload-shipping-cost').fill('4.50');
await page.check('#upload-shipping-zones input[value="ca"]');
await page.locator('.upload-shipping-zone', { hasText: 'Canada' }).locator('.upload-shipping-cost').fill('12');
// #4603: an each-additional-item amount above the first is refused on this step; a lower one is kept.
await page.locator('.upload-shipping-zone', { hasText: 'United States' }).first().locator('.upload-shipping-additional').fill('2');
await page.locator('.upload-shipping-zone', { hasText: 'Canada' }).locator('.upload-shipping-additional').fill('15');
await page.click('#upload-submit-btn');
await page.waitForTimeout(500);
const additionalRefusal = (await page.locator('#upload-status').textContent())?.trim();
console.log('an additional amount above the first is refused (should say cannot cost more):', additionalRefusal);
await page.locator('.upload-shipping-zone', { hasText: 'Canada' }).locator('.upload-shipping-additional').fill('3');
// #4603 (slice 4): opt into regional amounts under the United States: West $9 with $3 each additional; an additional with no amount is refused.
await page.check('.upload-shipping-regions-toggle input');
await page.locator('.upload-shipping-region', { hasText: /^East/ }).locator('.upload-shipping-additional').fill('1');
await page.click('#upload-submit-btn');
await page.waitForTimeout(500);
const regionRefusal = (await page.locator('#upload-status').textContent())?.trim();
console.log('an additional amount in a region with no amount is refused (should say set the shipping cost first):', regionRefusal);
await page.locator('.upload-shipping-region', { hasText: /^East/ }).locator('.upload-shipping-additional').fill('');
await page.locator('.upload-shipping-region', { hasText: /^West/ }).locator('.upload-shipping-cost').fill('9');
await page.locator('.upload-shipping-region', { hasText: /^West/ }).locator('.upload-shipping-additional').fill('3');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(500);
const { templates } = await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json());
const stored = templates.find((t) => t.name === PRODUCT);
console.log('stored costs (should be {"us":450,"ca":1200}):', JSON.stringify(stored?.metadata?.shippingZoneCosts));
console.log('stored additional amounts (should be {"us":200,"ca":300}):', JSON.stringify(stored?.metadata?.shippingZoneAdditionalCosts));
console.log('stored regional amounts (should be {"west":900} and {"west":300}):', JSON.stringify(stored?.metadata?.shippingUsRegionCosts), JSON.stringify(stored?.metadata?.shippingUsRegionAdditionalCosts));

// The same product's Edit shipping panel opens on the stored costs, and a changed cost is saved.
const row = () => page.locator('.seller-row').filter({ hasText: PRODUCT });
await row().locator('.seller-row-toggle').click();
await page.waitForTimeout(300);
await row().locator('.seller-more-settings-toggle').click();
// #4985: the seller's own view says what a buyer pays (the price plus the amounts that apply), one range while the amounts differ.
const buyerPaysBefore = (await row().locator('.seller-row-buyer-pays').textContent())?.trim();
console.log('the product says what a buyer pays (should be $5.00 plus $4.50 to $12.00):', buyerPaysBefore);
await row().locator('button', { hasText: 'Edit shipping' }).click();
await page.waitForTimeout(300);
const shown = await row().locator('.seller-shipping-zone-label .upload-shipping-cost').evaluateAll((els) => els.map((e) => e.value).filter(Boolean));
console.log('the panel opens on the stored costs (should be ["4.50","12.00"]):', JSON.stringify(shown));
const shownRegions = await row().locator('.upload-shipping-region .upload-shipping-cost').evaluateAll((els) => els.map((e) => e.value).filter(Boolean));
console.log('the panel opens on the stored regional amounts (should be ["9.00"]):', JSON.stringify(shownRegions));
await row().locator('.upload-shipping-region', { hasText: 'South' }).locator('.upload-shipping-cost').fill('7');
const shownAdditional = await row().locator('.seller-shipping-zone-label .upload-shipping-additional').evaluateAll((els) => els.map((e) => e.value).filter(Boolean));
console.log('the panel opens on the stored additional amounts (should be ["2.00","3.00"]):', JSON.stringify(shownAdditional));
await row().locator('.seller-shipping-zone-label').filter({ hasText: 'Canada' }).locator('.upload-shipping-cost').fill('9.99');
await row().locator('.seller-shipping-zone-label').filter({ hasText: 'Canada' }).locator('.upload-shipping-additional').fill('4');
await row().locator('button', { hasText: 'Save shipping' }).click();
await page.waitForFunction(
  () => Array.from(document.querySelectorAll('.seller-domestic-only-status')).some((el) => el.textContent === 'Saved.'),
  null,
  { timeout: 30000 },
);
const buyerPaysAfter = (await row().locator('.seller-row-buyer-pays').textContent())?.trim();
console.log('and follows a saved change (should be $4.50 to $9.99):', buyerPaysAfter);
const after = (await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json())).templates.find((t) => t.name === PRODUCT);
console.log('the changed cost is stored (should be {"us":450,"ca":999}):', JSON.stringify(after?.metadata?.shippingZoneCosts));
console.log('the changed additional amount is stored (should be {"us":200,"ca":400}):', JSON.stringify(after?.metadata?.shippingZoneAdditionalCosts));
console.log('the added South amount is stored (should hold west 900 and south 700):', JSON.stringify(after?.metadata?.shippingUsRegionCosts));

const pass = buyerPaysBefore === 'Buyers pay $5.00 plus shipping, $4.50 to $12.00 depending on where it goes.'
  && buyerPaysAfter === 'Buyers pay $5.00 plus shipping, $4.50 to $9.99 depending on where it goes.'
  && /cannot cost more than the first/.test(additionalRefusal ?? '') && /Set the shipping cost first/.test(regionRefusal ?? '')
  && JSON.stringify(stored?.metadata?.shippingUsRegionCosts) === '{"west":900}' && JSON.stringify(stored?.metadata?.shippingUsRegionAdditionalCosts) === '{"west":300}'
  && JSON.stringify(shownRegions) === '["9.00"]' && after?.metadata?.shippingUsRegionCosts?.west === 900 && after?.metadata?.shippingUsRegionCosts?.south === 700 && Object.keys(after?.metadata?.shippingUsRegionCosts ?? {}).length === 2
  && JSON.stringify(stored?.metadata?.shippingZoneAdditionalCosts) === '{"us":200,"ca":300}'
  && JSON.stringify(shownAdditional) === '["2.00","3.00"]' && JSON.stringify(after?.metadata?.shippingZoneAdditionalCosts) === '{"us":200,"ca":400}'
  && JSON.stringify(shown) === '["4.50","12.00"]' && JSON.stringify(after?.metadata?.shippingZoneCosts) === '{"us":450,"ca":999}' && costFields === 12 && /dollars/.test(refusal ?? '')
  && JSON.stringify(stored?.metadata?.shippingZoneCosts) === '{"us":450,"ca":1200}'
  && JSON.stringify(stored?.metadata?.shippingZones) === '["us","ca"]'
  && errors.length === 0;
await finish(browser, { pass, label: '#4812: the upload wizard stores a shipping cost per ticked zone behind the switch', errors });
