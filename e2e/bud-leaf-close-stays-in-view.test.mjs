// #5513 (owner, 2026-12-22): the close X stays in its corner however far a flower leaf is scrolled. At 390x844 in Shop,
// open the Help leaf, add tall filler, scroll to the bottom: the close must still sit within 8px of the leaf's top and
// inside its right edge, and must not push the heading down (it takes no row of its own).
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'LeafCloseTester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body[data-bud="on"]', { timeout: 30000 });
await openAccountMenu(page);
await page.locator('#bud-petal-row-help:visible').first().click();
await page.waitForSelector('#bud-leaf-help', { timeout: 5000 });

const r = await page.evaluate(async () => {
  const leaf = document.getElementById('bud-leaf-help');
  const read = () => {
    const c = leaf.querySelector('.bud-leaf-close').getBoundingClientRect();
    const b = leaf.getBoundingClientRect();
    return { top: Math.round(c.top - b.top), rightGap: Math.round(b.right - c.right), w: Math.round(c.width) };
  };
  await new Promise((res) => setTimeout(res, 800)); // the unfold
  const headingTop = leaf.querySelector('h2').getBoundingClientRect().top - leaf.getBoundingClientRect().top;
  const filler = document.createElement('div');
  filler.style.cssText = 'height:3000px;flex:none';
  leaf.querySelector('.bud-leaf-body').appendChild(filler);
  const before = read();
  leaf.scrollTop = leaf.scrollHeight;
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  return { before, after: read(), scrolled: Math.round(leaf.scrollTop), headingTop: Math.round(headingTop) };
});
console.log(JSON.stringify(r));
const ok = r.scrolled > 0 && r.after.top >= 0 && r.after.top <= 8 && r.after.rightGap >= 0 && r.after.rightGap < 24
  && r.after.top === r.before.top && r.headingTop <= 20 && r.after.w >= 44;
await finish(browser, { pass: ok && errors.length === 0, label: '#5513: a flower leaf keeps its close X in the corner while it scrolls', errors });
