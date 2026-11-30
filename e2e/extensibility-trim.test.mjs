// A seller marks an uploaded product extensible on one axis (see docs/API.md's
// "Extensible products (crop)"), a builder places it and crops it shorter
// with Trim, and reloading confirms the crop persisted server-side.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, clickUntilSelected, finish, goToMode, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');

const LABEL = 'Trim Suite Tester';
const PRODUCT_NAME = 'Trim Suite Crate';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', PRODUCT_NAME);
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 45000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 45000 });
await page.waitForTimeout(500);

// Mark it extensible on x with a 0.2m minimum.
const row = () => page.locator('.seller-row').filter({ hasText: PRODUCT_NAME });
await row().locator('.seller-row-toggle').click();
await page.waitForTimeout(300);
await row().locator('button', { hasText: 'Extensibility' }).click();
await page.waitForTimeout(300);
const xAxisRow = row().locator('.seller-axis-row').nth(0);
await xAxisRow.locator('input[type=checkbox]').check();
await xAxisRow.locator('.seller-min-input').fill('0.2');
await row().locator('button', { hasText: 'Save' }).and(page.locator('.seller-save-btn')).click();
await page.waitForTimeout(800);
const saveStatus = await row().locator('.seller-row-status').textContent();
console.log('extensibility save status (should say Saved):', saveStatus);

await page.click('#seller-close-btn');
await page.waitForTimeout(300);

// #540 made Sell a genuine currentMode (a real reload + bootstrap() on
// entry) rather than a modal overlay, so closing it leaves the seller
// looking at their own showcase array, not a live Build-mode scene
// underneath — switch back explicitly, same as seller-upload-and-resize.test.mjs.
await goToMode(page, 'build');
await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
await page.waitForSelector('#add-item-btn', { timeout: 15000 });
await page.waitForTimeout(500);

// Place it, select it, and confirm the X trim field is the only one active.
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: PRODUCT_NAME }).click();
await page.waitForTimeout(300);
await page.mouse.click(210, 400);
await page.waitForTimeout(1000);
const productInfo = await page.textContent('#item-card-name');
console.log('selected product right after placing (should be product name):', productInfo);

await page.click('#mode-trim');
await page.waitForTimeout(500);
const xActive = await page.locator('.trim-axis-field[data-trim-axis="x"]').evaluate((el) => el.classList.contains('active'));
const yActive = await page.locator('.trim-axis-field[data-trim-axis="y"]').evaluate((el) => el.classList.contains('active'));
console.log('X trim field active (should be true):', xActive);
console.log('Y trim field active (should be false, not declared extensible):', yActive);

// #1760: aria-pressed should mirror .active on the Trim toggle, same as #1503 already made true for
// the Shop/Build/Sell nav and the Seller browse/manage toggle (#3689: Move and Rotate are gone).
const trimAriaPressed = await page.locator('#mode-trim').getAttribute('aria-pressed');
console.log('Trim button aria-pressed after selecting it (should be "true"):', trimAriaPressed);

// #3545: a typed length below the seller's 0.2 m floor is held at the floor and says so (the floor is not on screen).
await page.fill('.trim-axis-field[data-trim-axis="x"] .trim-length-input', '0.05');
await page.locator('.trim-axis-field[data-trim-axis="x"] .trim-length-input').dispatchEvent('change');
await page.waitForTimeout(800);
const limitNote = await page.locator('#selection-action-status-text').textContent();
console.log('floor note after typing 0.05 (should name 0.20m):', limitNote);

// Crop it down to 0.5m via the text field (not the drag handle — simpler
// and just as real a write path, see docs/API.md's "Dragging the Trim
// gizmo" for the handle itself).
await page.fill('.trim-axis-field[data-trim-axis="x"] .trim-length-input', '0.5');
await page.locator('.trim-axis-field[data-trim-axis="x"] .trim-length-input').dispatchEvent('change');
await page.waitForTimeout(800);

// Reload — a fresh session, same builder — and confirm the crop persisted.
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: false });
await page.waitForSelector('#account-menu-toggle', { timeout: 10000 });
await page.waitForTimeout(2000);

const infoAfterReload = await clickUntilSelected(page, {
  x: 210, yStart: 330, yEnd: 400, expectedText: PRODUCT_NAME,
});
const reselected = infoAfterReload.includes(PRODUCT_NAME);
console.log('reselected after reload (should be true):', reselected, infoAfterReload);

await page.click('#mode-trim');
await page.waitForTimeout(500);
const xAfterReload = await page.locator('.trim-axis-field[data-trim-axis="x"] .trim-length-input').inputValue();
console.log('persisted X length after reload (should be 0.50):', xAfterReload);

const pass = saveStatus.includes('Saved') && productInfo.includes(PRODUCT_NAME) &&
  xActive === true && yActive === false &&
  trimAriaPressed === 'true' &&
  limitNote === "That's as short as this can be cut: 0.20m." &&
  reselected && Math.abs(Number(xAfterReload) - 0.5) < 0.01 &&
  errors.length === 0;
await finish(browser, { pass, label: 'extensibility + Trim crop persists across reload', errors });
