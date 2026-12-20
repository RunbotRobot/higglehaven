// #5142 (part of #5126): the seller's card says when stock is held for a bank payment that is on its way. A bank payment takes
// what it pays for out of the count days before any order exists, so the card would read a lower number, or "Sold out", with
// nothing in Orders to explain it. The counts are the server's (GET /api/seller-stock-holds); no bank payment can be made on
// this server (the payment switch is off), so the route's answer is given here and the page is what is walked: the stock
// line, the hint under the stock field, and that a card whose product has no stock number never asks.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, openAddProductLeaf, finish } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const { browser, page, errors } = await launchPage({ promptAnswer: 'Held Stock Tester', viewport: { width: 390, height: 844 } });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

// The product's id, from the server's own answer when it is made.
let templateId = null;
page.on('response', async (response) => {
  if (response.request().method() !== 'POST' || !new URL(response.url()).pathname.endsWith('/api/catalog')) return;
  try { templateId = (await response.json()).template?.templateId ?? templateId; } catch { /* not the product */ }
});
// What is held, as the route would say it. `held` is changed below; every ask is counted.
let held = 0;
let asks = 0;
await page.route('**/api/seller-stock-holds', async (route) => {
  asks += 1;
  await route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ shown: true, holds: held > 0 && templateId ? [{ templateId, quantity: held }] : [] }) });
});

await chooseIdentity(page, { mode: 'sell', label: 'Held Stock Tester', isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.click('#seller-close-btn');
await openAddProductLeaf(page);
await page.fill('#upload-name', 'Held Crate');
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await page.waitForTimeout(1500);
check(!!templateId, 'the product was made');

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
const stockLine = () => page.textContent('#seller-product-card-stock');
const closeCard = async () => { await page.click('#seller-product-card-close-btn'); await page.waitForTimeout(300); };
const waitForLine = (text) => page.waitForFunction((want) => document.getElementById('seller-product-card-stock').textContent === want, text, { timeout: 10000 })
  .then(() => true, () => false);

// No stock number: nothing can be held, and nothing is asked.
check(await tapProduct(), 'tapping the product blooms its card');
await page.waitForTimeout(500);
check((await stockLine()) === 'No limit on stock', `a product with no limit reads so (${await stockLine()})`);
check(asks === 0, `a card on a product with no stock number does not ask what is held (asked ${asks})`);

// Two can still be sold and one more is held: the card says where the third is.
await page.click('#seller-product-card-stock-btn');
await page.fill('#seller-product-card-stock-input', '2');
await page.click('#seller-product-card-stock-save-btn');
check(await waitForLine('2 in stock'), 'stock saved from the card');
await closeCard();
held = 1;
check(await tapProduct(), 'the card opens again');
const heldLine = '2 in stock. 1 more is held for a bank payment on its way.';
check(await waitForLine(heldLine), `the card says one more is held (${await stockLine()})`);
check(asks === 1, `the card asked what is held once (asked ${asks})`);
await page.click('#seller-product-card-stock-btn');
const hint = await page.textContent('#seller-product-card-stock-hint');
check(hint === 'Leave it blank for no limit. 1 held for a bank payment is not counted in this number. It comes back if the payment does not arrive.',
  `the stock field says the held one is not in the number (${hint})`);
check((await page.inputValue('#seller-product-card-stock-input')) === '2', 'the field holds what can still be sold');
// The line fits inside the card at phone width.
const fits = await page.evaluate(() => {
  const card = document.getElementById('seller-product-card').getBoundingClientRect();
  return ['seller-product-card-stock', 'seller-product-card-stock-hint'].every((id) => {
    const box = document.getElementById(id).getBoundingClientRect();
    return box.left >= card.left - 0.5 && box.right <= card.right + 0.5 && box.width > 0;
  }) && card.left >= 0 && card.right <= innerWidth;
});
check(fits, 'the line and the hint sit inside the card, and the card inside the screen');
if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: path.join(process.env.E2E_SHOT_DIR, 'seller-stock-held.png') });

// The last one held: not sold out, held.
await page.fill('#seller-product-card-stock-input', '0');
await page.click('#seller-product-card-stock-save-btn');
check(await waitForLine('None in stock. 1 is held for a bank payment on its way.'), `a product whose last one is held does not read as sold out (${await stockLine()})`);

await finish(browser, { pass: pass && errors.length === 0, label: 'seller-stock-held-line (#5142)', errors });
