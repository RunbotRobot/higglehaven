// #4923: a leaf and the open flower are never on screen together. At 390x844 in Shop: open the Help leaf, then tap the
// bud. The leaf folds away (the real leaf is gone) and the flower opens with its leaves reachable, instead of opening
// underneath the sheet where its leaves showed faintly through it and a tap landed on the sheet.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Bud Over Leaf';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body[data-bud="on"]', { timeout: 30000 });

await openAccountMenu(page);
await page.locator('#bud-row button:visible', { hasText: /^Help$/ }).first().click();
await page.waitForSelector('#bud-leaf-help', { timeout: 5000 });
const flowerFoldedWithLeaf = await page.evaluate(() => !document.getElementById('account-menu-panel').classList.contains('expanded'));

await page.click('#account-menu-toggle');
await page.waitForFunction(() => document.getElementById('account-menu-panel').classList.contains('expanded'), null, { timeout: 5000 });
const after = await page.evaluate(() => ({
  realLeaves: document.querySelectorAll('.bud-leaf:not(.bud-leaf-folding)').length,
  flowerOpen: document.getElementById('account-menu-panel').classList.contains('expanded'),
}));
console.log('flower folded while the leaf was open:', flowerFoldedWithLeaf, '| after tapping the bud:', JSON.stringify(after));

const pass = flowerFoldedWithLeaf && after.realLeaves === 0 && after.flowerOpen;
await finish(browser, { pass, label: '#4923: opening the flower over an open leaf folds the leaf first', errors });
