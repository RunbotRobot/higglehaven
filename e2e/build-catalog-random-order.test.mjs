// #5028 (owner, 2026-12-02): Build's catalog opens in a random order, new each time it is opened, so every product gets
// an equal first glance; a search shows only the products that contain what was typed, in that same order.
import { launchPage, chooseIdentity, claimLandlet, finish, openBudMenuOf } from './helpers.mjs';

const LABEL = 'Catalog Random Order';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(800);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

// The names in the order the person sees them (CSS order), hidden tiles left out.
const shownOrder = () => page.evaluate(() => [...document.querySelectorAll('#catalog-picker-grid .catalog-tile')]
  .filter((tile) => !tile.hidden)
  .sort((a, b) => Number(getComputedStyle(a).order) - Number(getComputedStyle(b).order))
  .map((tile) => tile.querySelector('.catalog-tile-name').textContent.trim()));

async function openOnce() {
  await page.click('#account-menu-toggle');
  await page.waitForSelector('#account-menu-panel.expanded', { timeout: 5000 });
  await openBudMenuOf(page, 'build');
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  await page.waitForTimeout(200);
  const order = await shownOrder();
  await page.click('#add-item-btn'); // closes it again
  await page.waitForTimeout(200);
  return order;
}

const openings = [];
for (let i = 0; i < 8; i += 1) openings.push(await openOnce());
const names = [...openings[0]].sort();
check(names.length >= 4, `the catalog has several products (${names.length})`);
check(openings.every((o) => o.length === names.length && [...o].sort().join('|') === names.join('|')), 'every opening lists every product exactly once');
const distinct = new Set(openings.map((o) => o.join('|')));
check(distinct.size > 1, `the order is not the same at every opening (${distinct.size} different orders in 8)`);
const alphabetical = [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())).join('|');
check([...distinct].some((o) => o !== alphabetical), 'the order is not alphabetical');

// A search: only products that contain what was typed, in the order the opening had.
await page.click('#account-menu-toggle').catch(() => {});
await page.waitForTimeout(200);
await openBudMenuOf(page, 'build');
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
const full = await shownOrder();
const word = full.find((n) => n.length >= 3).slice(0, 3).toLowerCase();
await page.fill('#catalog-search-input', word);
await page.waitForTimeout(300);
const found = await shownOrder();
check(found.length > 0 && found.every((n) => n.toLowerCase().includes(word)), `a search shows only products containing "${word}" (${found.join(', ')})`);
check(found.join('|') === full.filter((n) => n.toLowerCase().includes(word)).join('|'), 'the matches keep the order the opening had');
await page.fill('#catalog-search-input', 'zzzz-no-such-product');
await page.waitForTimeout(300);
check((await shownOrder()).length === 0, 'a search with no match shows no products');

await finish(browser, { pass: pass && errors.length === 0, label: '#5028: Build catalog opens in a random order and a search shows only matches', errors });
