// #5258: a seller's description and detail rows. Add a product takes them under the name (a half-filled row is refused on that step);
// My products > Edit description shows what was saved, changes it, and clearing both takes it off. What is stored is read back from the
// catalog (metadata.description and metadata.specs).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'EditDescription';
const PRODUCT = 'Described Crate';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', PRODUCT);
await page.fill('#upload-price', '0');
await page.fill('#upload-description', '  Solid pine.\nMade by hand. ');
await page.click('#upload-add-detail-btn');
await page.locator('#upload-product-text .product-text-row input').nth(0).fill('Material');
// A row with only a name is refused on this step, with the sentence the server uses.
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => /needs a value/.test(document.getElementById('upload-status')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
check(/Detail row 1 needs a value\./.test(await page.textContent('#upload-status')), 'a detail with a name and no value is refused on the step that holds it');
check(await page.locator('#upload-step-dimensions').isHidden(), 'and the wizard did not move on');
await page.locator('#upload-product-text .product-text-row input').nth(1).fill('pine');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(500);

const stored = async () => (await page.evaluate(async () => (await fetch('/api/catalog?limit=100')).json())).templates.find((t) => t.name === PRODUCT);
let t = await stored();
check(t?.metadata?.description === 'Solid pine.\nMade by hand.', `the description was saved from Add a product (${JSON.stringify(t?.metadata?.description)})`);
check(JSON.stringify(t?.metadata?.specs) === JSON.stringify([{ label: 'Material', value: 'pine' }]), `and its detail row (${JSON.stringify(t?.metadata?.specs)})`);

const row = () => page.locator('.seller-row').filter({ hasText: PRODUCT });
await row().locator('.seller-row-toggle').click();
await page.waitForTimeout(300);
await row().locator('.seller-describe-toggle').click();
await page.waitForTimeout(300);
const panel = () => row().locator('.seller-describe-panel');
check((await panel().locator('textarea').inputValue()) === 'Solid pine.\nMade by hand.', 'Edit description shows what was saved');
check(await panel().locator('.product-text-row').count() === 1, 'with its detail row');

await panel().locator('textarea').fill('Solid pine, oiled.');
await panel().locator('button', { hasText: 'Add a detail' }).click();
await panel().locator('.product-text-row').nth(1).locator('input').nth(0).fill('Finish');
await panel().locator('.product-text-row').nth(1).locator('input').nth(1).fill('oil');
await panel().locator('.seller-describe-save-btn').click();
await page.waitForFunction(() => Array.from(document.querySelectorAll('.seller-describe-status')).some((el) => /Saved/.test(el.textContent)), null, { timeout: 30000 });
t = await stored();
check(t?.metadata?.description === 'Solid pine, oiled.', `the edited description is stored (${JSON.stringify(t?.metadata?.description)})`);
check(t?.metadata?.specs?.length === 2 && t.metadata.specs[1].label === 'Finish' && t.metadata.specs[1].value === 'oil', 'and the new detail row');

// Clear both: nothing is kept.
await panel().locator('textarea').fill('');
for (let i = 0; i < 2; i += 1) await panel().locator('.product-text-row').first().locator('button', { hasText: 'Remove' }).click();
await panel().locator('.seller-describe-save-btn').click();
await page.waitForFunction(() => Array.from(document.querySelectorAll('.seller-describe-status')).some((el) => /Saved/.test(el.textContent)), null, { timeout: 30000 });
t = await stored();
check(t?.metadata?.description === undefined && t?.metadata?.specs === undefined, `clearing both takes them off (${JSON.stringify(t?.metadata)})`);

await finish(browser, { pass: pass && errors.length === 0, label: "#5258: a seller's description and detail rows: Add a product, Edit description, clearing", errors });
