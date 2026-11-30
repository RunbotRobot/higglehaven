// #4881: with the browser's text doubled (found walking #4815) the open flower's leaves broke a word in the middle
// ("lándlet / s") and ran off the left edge, and the Shop, Build and Sell petals clipped their words. A leaf now grows
// with the text and the stem moves out with it; a petal is drawn larger (src/ui/bud.js sets --ts and --petal-ts).
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Large Text';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body[data-bud="on"]', { timeout: 30000 });

async function read() {
  return page.evaluate(() => {
    const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const leaves = [...document.querySelectorAll('#account-menu-panel > button, #account-menu-panel .bud-pair button')].filter(shown).map((e) => {
      const r = e.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(e);
      const tops = new Set([...range.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top / 4)));
      return { text: e.textContent.trim(), left: r.left, right: r.right, lines: tops.size, words: e.textContent.trim().split(/\s+/).length };
    });
    const petals = [...document.querySelectorAll('#bud-modes .mode-nav-btn')].filter(shown).map((e) => {
      const m = new DOMMatrix(getComputedStyle(e).transform);
      const label = e.querySelector('.mode-nav-label').getBoundingClientRect();
      return { mode: e.dataset.mode, scale: Math.hypot(m.a, m.b), labelLeft: label.left, labelRight: label.right };
    });
    return { leaves, petals, vw: innerWidth };
  });
}

// (a leaf is its picture, one line, and its word, one line a word at most)
// Upright at the normal size: the petals are drawn at their own size.
await openAccountMenu(page);
await page.waitForTimeout(1200);
const normal = await read();
check(normal.petals.length === 3 && normal.petals.every((p) => Math.abs(p.scale - 1) < 0.01), `at normal text the petals are not scaled (${JSON.stringify(normal.petals.map((p) => p.scale))})`);
await page.keyboard.press('Escape');
await page.waitForTimeout(600);

// Doubled text, as the browser's own setting makes it.
await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
await page.setViewportSize({ width: 391, height: 844 }); // a resize is when the flower re-reads the text size
await page.waitForTimeout(500);
await openAccountMenu(page);
await page.waitForTimeout(1500);
const big = await read();
console.log('200%:', JSON.stringify(big.leaves.map((l) => `${l.text}:${l.lines}/${l.words}:${Math.round(l.left)}-${Math.round(l.right)}`)));
check(big.leaves.length >= 4, `the open Shop menu has its leaves (${big.leaves.length})`);
check(big.leaves.every((l) => l.lines <= l.words + 1), 'no leaf word is broken in the middle at doubled text');
check(big.leaves.every((l) => l.left >= 0 && l.right <= big.vw), 'every leaf is inside the width at doubled text');
check(big.petals.length === 3 && big.petals.every((p) => p.scale > 1.4), `the petals are drawn larger (${JSON.stringify(big.petals.map((p) => p.scale))})`);
check(big.petals.every((p) => p.labelLeft >= 0 && p.labelRight <= big.vw), 'every petal word is on the screen');

await finish(browser, { pass, label: 'Large text flower', errors });
