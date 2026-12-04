// #4891: on a screen 360 px wide or less the row of four icons beside the head is two by two at the right edge, so it
// no longer covers the Shop petal's word (it started at x 136 at 320 wide with doubled text); on a wider screen it stays
// one row. No switch: this is the plain layout.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const NAME = 'Narrow Grid Row';
const session = await launchPage({ promptAnswer: NAME, viewport: { width: 320, height: 640 } });
const page = session.page;
await chooseIdentity(page, { mode: 'build', label: NAME, isNew: true });
await claimLandlet(page);

async function measure(root) {
  await page.evaluate((r) => { document.documentElement.style.fontSize = r; window.dispatchEvent(new Event('resize')); }, root);
  await openAccountMenu(page);
  await page.waitForSelector('#bud-row', { state: 'visible', timeout: 10000 });
  await page.waitForTimeout(1200);
  return page.evaluate(() => {
    const row = document.getElementById('bud-row').getBoundingClientRect();
    const shop = document.querySelector('#bud-modes .mode-nav-btn[data-mode="shop"] .mode-nav-label').getBoundingClientRect();
    return { rowLeft: row.left, rowRight: row.right, rowW: row.width, rowH: row.height, shopRight: shop.right, columns: getComputedStyle(document.getElementById('bud-row')).gridTemplateColumns.split(' ').length, viewport: innerWidth };
  });
}
const plain = await measure('100%');
const large = await measure('200%');
await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; });
await page.setViewportSize({ width: 420, height: 860 });
await page.waitForTimeout(1200);
const wide = await page.evaluate(() => { const r = document.getElementById('bud-row').getBoundingClientRect(); return { w: r.width, h: r.height }; });
console.log({ plain, large, wide });
const pass = [plain, large].every((m) => m.columns === 2 && m.rowLeft >= m.shopRight && m.rowRight <= m.viewport) && wide.w > wide.h * 1.5; // #5021: the row holds two icons now (Settings, Help), so one row is twice as wide as tall, not four times
await finish(session.browser, { pass, label: '#4891: at 360 px and under the icon row is two by two and clear of the Shop word; wider it stays one row', errors: [] });
