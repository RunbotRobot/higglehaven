// #4877: at doubled text the Shop / Build / Sell petals grow with it, so each word sits inside its own petal and the
// three words do not run into each other (they were cut off and overlapping). Phone viewport; the root text size is set
// the way the browser's own setting scales it.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const NAME = 'Petal Large Text';
const session = await launchPage({ promptAnswer: NAME });
const page = session.page;
await chooseIdentity(page, { mode: 'build', label: NAME, isNew: true });
await claimLandlet(page);
await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; window.dispatchEvent(new Event('resize')); });
await openAccountMenu(page);
await page.waitForSelector('#bud-modes .mode-nav-btn', { state: 'visible', timeout: 10000 });
await page.waitForTimeout(1200);
const boxes = await page.evaluate(() => [...document.querySelectorAll('#bud-modes .mode-nav-btn')].map((btn) => {
  const label = btn.querySelector('.mode-nav-label').getBoundingClientRect();
  const petal = btn.getBoundingClientRect();
  return {
    mode: btn.dataset.mode,
    label: { l: label.left, r: label.right, t: label.top, b: label.bottom },
    petalW: parseFloat(getComputedStyle(btn).width),
    labelW: label.width,
    wordsFit: [...btn.querySelectorAll('.mode-nav-label')].every((el) => el.scrollWidth <= el.clientWidth + 1),
    petalBox: { l: petal.left, r: petal.right },
  };
}));
// #5366: at doubled text nothing of the flower runs off the screen: every petal's word and the right-hand (Build) petal itself stay inside the viewport.
const inside = await page.evaluate(() => [...document.querySelectorAll('#bud-modes .mode-nav-btn, #bud-modes .ring-petal-btn')].filter((b) => getComputedStyle(b).display !== 'none').map((btn) => {
  const label = btn.querySelector('.mode-nav-label, .ring-petal-label, span:last-child')?.getBoundingClientRect() || btn.getBoundingClientRect();
  const box = btn.getBoundingClientRect();
  const wordIn = label.left >= 0 && label.right <= window.innerWidth;
  const boxIn = btn.dataset.mode !== 'build' || (box.left >= 0 && box.right <= window.innerWidth);
  return { id: btn.dataset.mode || btn.dataset.petal, wordIn, boxIn, l: Math.round(label.left), r: Math.round(label.right), bl: Math.round(box.left), br: Math.round(box.right) };
}));
const allInside = inside.length >= 5 && inside.every((x) => x.wordIn && x.boxIn);
console.log('on screen at 200% (should all be true):', allInside, JSON.stringify(inside));
// #5366: and the stem's leaves (Friends, Chat, Cart, Notices ...) stay inside the screen as well.
const leaves = await page.evaluate(() => [...document.querySelectorAll('#account-menu-panel button')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => { const r = b.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: window.innerWidth }; }));
const leavesInside = leaves.length >= 3 && leaves.every((x) => x.l >= 0 && x.r <= x.w);
console.log('leaves on screen at 200% (should be true):', leavesInside, JSON.stringify(leaves));
// #5366: the compass (in the head's row) is not left behind a petal: no petal's box covers it.
const compass = await page.evaluate(() => {
  const c = document.querySelector('#compass-panel')?.getBoundingClientRect();
  if (!c || c.width === 0) return { shown: false, covered: [] };
  // A petal is tilted and rounded, so its bounding box is looser than the petal: test five points of the dial against what is drawn there.
  const pts = [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]].map(([fx, fy]) => [c.left + c.width * fx, c.top + c.height * fy]);
  const covered = [...new Set(pts.flatMap(([x, y]) => document.elementsFromPoint(x, y).map((e) => e.closest('#bud-modes .mode-nav-btn, #bud-modes .ring-petal-btn')).filter(Boolean).map((b) => b.dataset.mode || b.dataset.petal)))];
  return { shown: true, covered, l: Math.round(c.left), r: Math.round(c.right), w: window.innerWidth };
});
const compassClear = compass.covered.length === 0 && (!compass.shown || (compass.l >= 0 && compass.r <= compass.w));
console.log('compass clear of the petals at 200% (should be true):', compassClear, JSON.stringify(compass));
const overlap = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
let anyOverlap = false;
for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) if (overlap(boxes[i].label, boxes[j].label)) anyOverlap = true;
const grown = boxes.every((b) => b.petalW > 84);
const fit = boxes.every((b) => b.labelW <= b.petalW);
console.log({ boxes: boxes.map((b) => ({ mode: b.mode, petalW: Math.round(b.petalW), labelW: Math.round(b.labelW) })), anyOverlap, grown, fit });
await finish(session.browser, { pass: boxes.length === 3 && grown && fit && !anyOverlap && allInside && leavesInside && compassClear, label: '#4877: the Shop/Build/Sell petals grow with the text; each word fits and none overlap', errors: [] });
