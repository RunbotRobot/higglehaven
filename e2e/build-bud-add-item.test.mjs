// #3688 (part of #3654, Build in the bud): in Build the old top row is gone and the interface is
// the bud; "Add product" is a petal of it (no separate button over the world); it opens the catalog
// straight to the whole catalog (#5755: no strip, no "All products" button), every tile in a new random
// order at each opening, whatever was placed recently. 390x844.
import { launchPage, chooseIdentity, claimLandlet, finish, openBudMenuOf, pretendPromptBuildIsOn } from './helpers.mjs';

const LABEL = 'Build Bud Add Item';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await pretendPromptBuildIsOn(page); // #6031
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(800);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const shown = (selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}, selector);

// Resting Build: the bud, and none of the old row or the old Add Item button.
check(await page.evaluate(() => document.body.dataset.bud) === 'on', 'Build has the bud');
check(await shown('#account-menu-toggle'), 'the bud is on screen');
check(!(await shown('#mode-nav')) && !(await shown('#wordmark-panel')), 'the old top row (wordmark and mode buttons) is gone in Build');
check(!(await shown('#add-item-btn')), 'Add product is not drawn over the world while the bud is closed');

// Open the bud: Add product is a petal, with Shop and Sell beside the account rows.
await page.click('#account-menu-toggle');
await page.waitForSelector('#account-menu-panel.expanded', { timeout: 5000 });
// #4025: the bud opens on Build's own menu, so Add product is there at once.
await openBudMenuOf(page, 'build');
check(await shown('#add-item-btn'), 'Add product is a petal of the open bud');
check((await page.textContent('#add-item-btn')).trim() === 'Add product', 'its words are "Add product"');
check(await shown('.mode-nav-btn[data-mode="shop"]') && await shown('.mode-nav-btn[data-mode="sell"]'), 'Shop and Sell are petals');

// The catalog opens as the whole catalog (#5755).
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
check(await shown('#catalog-search-input') && await shown('#catalog-search-scope-tabs') && await shown('#catalog-mode-tabs'), 'the catalog opens whole, with its search, scopes and tabs');
check(!(await page.evaluate(() => !!document.getElementById('catalog-all-items-btn') || document.getElementById('catalog-picker').classList.contains('strip'))), 'there is no strip and no "All products" button');
const tileCount = await page.locator('#catalog-picker-grid .catalog-tile').count();
check(tileCount >= 3, `the catalog has products to order (${tileCount})`);

// Placing: pick Tree. The petal then says Cancel placing.
await page.locator('#catalog-picker-grid .catalog-tile').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
check((await page.textContent('#add-item-btn')).trim() === 'Cancel placing', 'while placing, the petal says "Cancel placing"');
await page.mouse.click(160, 380);
await page.waitForTimeout(1000);
check((await page.textContent('#add-item-btn')).trim() === 'Add product', 'after placing, the petal says "Add product" again');

// A new random order at each opening, even with a product just placed: recents do not lead.
const orderNow = () => page.evaluate(() => [...document.querySelectorAll('#catalog-picker-grid .catalog-tile')]
  .sort((a, b) => Number(getComputedStyle(a).order) - Number(getComputedStyle(b).order))
  .map((t) => t.dataset.templateId).join(','));
const orders = new Set();
for (let i = 0; i < 8; i += 1) {
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  orders.add(await orderNow());
  await page.click('#add-item-btn');
  await page.waitForFunction(() => !document.getElementById('catalog-picker').classList.contains('visible'), null, { timeout: 5000 });
}
check(orders.size >= 2, `the order is new at each opening (${orders.size} different orders in 8 openings)`);

await finish(browser, { pass: pass && errors.length === 0, label: '#5755: Build in the bud: Add product is a petal and opens the whole catalog in a new random order', errors });
