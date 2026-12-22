// #5513 (owner, 2026-12-22): "When I scroll down in Settings the X isn't visible in Shop." The close control stays in the panel's
// upper-right corner however far Settings is scrolled, at phone size and at doubled text; and the Shop tab's field titles share
// one weight.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Settings Close Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.setViewportSize({ width: 390, height: 844 });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });

const readCorner = () => page.evaluate(() => {
  const panel = document.querySelector('#settings-modal-content');
  const close = document.querySelector('#settings-close-btn').getBoundingClientRect();
  const box = panel.getBoundingClientRect();
  return { scrolled: panel.scrollTop, canScroll: panel.scrollHeight > panel.clientHeight + 4, top: close.top - box.top, rightGap: box.right - close.right, w: close.width, h: close.height };
});

await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 10000 });
await page.click('.settings-tab-btn[data-section="shop"]');
await page.waitForFunction(() => document.querySelector('.settings-field-title'), null, { timeout: 10000 });

const before = await readCorner();
await page.evaluate(() => { const p = document.querySelector('#settings-modal-content'); p.scrollTop = p.scrollHeight; });
await page.waitForTimeout(200);
const after = await readCorner();
console.log('before scrolling:', before, 'after:', after);

// With doubled text the panel is much taller, so it certainly scrolls.
await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
await page.waitForTimeout(200);
await page.evaluate(() => { const p = document.querySelector('#settings-modal-content'); p.scrollTop = p.scrollHeight; });
await page.waitForTimeout(200);
const large = await readCorner();
console.log('doubled text, scrolled:', large);

const weights = await page.evaluate(() => [...document.querySelectorAll('.settings-field-title')].map((e) => getComputedStyle(e).fontWeight));
console.log('field title weights:', weights);

const near = (c) => c.top >= 0 && c.top < 24 && c.rightGap >= 0 && c.rightGap < 24;
const pass = near(before) && near(after) && near(large) && (after.scrolled > 0 || large.scrolled > 0)
  && weights.length > 0 && new Set(weights).size === 1 && Number(weights[0]) >= 600;
await finish(browser, { pass, label: '#5513: the Settings close X stays in the corner while scrolled; the Shop tab field titles share one weight', errors });
