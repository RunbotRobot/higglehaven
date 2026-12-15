// #5027 (slice 3): the catalog picture of a product stands as its seller stood it. A first picture is drawn upright; after
// the rings turn it on the product's card the picture is drawn again with the new orientation (a quarter turn about the left-right axis)
// and the catalog tile is redrawn from it. 390x844.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, openAddProductLeaf, finish } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const { browser, page, errors } = await launchPage({ promptAnswer: 'Turn Picture Tester', viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'sell', label: 'Turn Picture Tester', isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

await page.click('#seller-close-btn');
await openAddProductLeaf(page);
await page.fill('#upload-name', 'Turn Crate');
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await page.waitForTimeout(1500);

// The first picture was drawn upright.
const first = await page.evaluate(() => window.__lastCatalogThumbnailRotation);
check(first && first.rotationX === 0, `the first picture is drawn upright (${JSON.stringify(first)})`);

async function tapProduct() {
  for (const fy of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7]) {
    for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
      await page.mouse.click(390 * fx, 844 * fy);
      await page.waitForTimeout(420);
      if (await page.locator('#seller-product-card').isVisible()) return true;
    }
  }
  return false;
}
check(await tapProduct(), 'tapping the product blooms its card');
// #5277: the rings turn the product now (no Turn button): a finished ring drag, stood in for by the test hook, is a quarter turn about the left-right axis.
check(await page.evaluate((q) => window.__testSellerRingTurn(q, 0, 0), Math.PI / 2), 'the rings stand on the open product');

// A quarter turn is saved and the picture is drawn again from it.
await page.waitForFunction(() => {
  const r = window.__lastCatalogThumbnailRotation;
  return r && Math.abs(r.rotationX - Math.PI / 2) < 1e-6;
}, null, { timeout: 30000 }).catch(() => {});
const second = await page.evaluate(() => window.__lastCatalogThumbnailRotation);
check(second && Math.abs(second.rotationX - Math.PI / 2) < 1e-6, `after a ring turn the picture is drawn a quarter turn (${JSON.stringify(second)})`);

await finish(browser, { pass: pass && errors.length === 0, label: '#5027: the catalog picture follows how the seller stands the product', errors });
