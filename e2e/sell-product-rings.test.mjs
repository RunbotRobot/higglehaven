// #5277 slice 2: the Sell showroom shows the same three rotation rings Build shows on the product whose card is open; letting go of a ring
// saves how the product now stands (metadata.orientation, what a builder placing it gets) and draws the page again from it. A real finger on a
// ring cannot be aimed from a test (the rings are drawn in 3D), so a drag end is stood in for by the test hook, which turns the open mesh and
// ends the drag the way TransformControls does; what is checked is everything after it, and that the card, the rings and a tap on the ground
// still behave.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, openAddProductLeaf, finish } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const { browser, page, errors } = await launchPage({ promptAnswer: 'Sell Rings Tester', viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'sell', label: 'Sell Rings Tester', isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

// One product, added from the bud with My products closed: it must appear on the shelf by itself.
await page.click('#seller-close-btn');
await openAddProductLeaf(page);
await page.fill('#upload-name', 'Ring Crate');
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await page.waitForTimeout(1500);
const shelf = await page.evaluate(() => window.__testSellerShowcaseCount());
console.log('products on the shelf with My products closed (should be 1):', shelf);
check(shelf === 1, 'a product added from the bud with My products closed appears on the shelf by itself');

async function tapProduct() {
  for (const fy of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7]) {
    for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
      await page.mouse.click(390 * fx, 844 * fy);
      await page.waitForTimeout(420); // slower than a double-tap, which flies
      if (await page.locator('#seller-product-card').isVisible()) return true;
    }
  }
  return false;
}
const tapped = await tapProduct();
check(tapped, 'tapping the product blooms its card');
check(await page.evaluate(() => window.__testSellerRingsAttached()), 'the three rings stand on the product whose card is open');

// A turn the seller made with the rings: about the up axis, an eighth of a turn.
const turned = await page.evaluate(() => window.__testSellerRingTurn(0, 0, Math.PI / 4));
check(turned, 'the test hook found the open product');
await page.waitForTimeout(2500); // saved, then the page is drawn again
const stored = await page.evaluate(async () => {
  const { templates } = await (await fetch('/api/catalog?limit=100')).json();
  const t = templates.find((x) => x.name === 'Ring Crate');
  return t?.metadata?.orientation ?? null;
});
console.log('stored orientation:', JSON.stringify(stored));
check(stored && Math.abs(stored.rotationZ - Math.PI / 4) < 1e-6 && stored.rotationX === 0 && stored.rotationY === 0, 'the angles the rings left are what is stored');

// After the redraw the card went with the old mesh; the product stands as turned, and a tap opens its card with the rings on it again.
const again = await tapProduct();
check(again, 'tapping the product again blooms its card');
check(await page.evaluate(() => window.__testSellerRingsAttached()), 'the rings are on the product again');

// A tap on empty ground puts the card away, and the rings with it.
await page.mouse.click(30, 700);
await page.waitForTimeout(600);
check(!(await page.locator('#seller-product-card').isVisible()), 'a tap on the ground still puts the card away');
check(!(await page.evaluate(() => window.__testSellerRingsAttached())), 'no ring stands on anything once the card is away');

await finish(browser, { pass: pass && errors.length === 0, label: 'Sell showroom: rotation rings on the open product save how it stands (#5277)', errors });
