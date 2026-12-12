// #5301: each petal's picture and word sit on the petal's own centre line, in its widest part, at every angle round the ring (#5253).
// Measured, not eyeballed: for each petal the offset of the icon's and the word's boxes from the line from the head's centre along the
// petal (perpendicular), and how far out along it each stands against where the petal is widest. STILLS_DIR=<dir> also saves a picture.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const STILLS = process.env.STILLS_DIR || '';
const TEXT = Number(process.env.TEXT_PERCENT || 100);
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const LABEL = 'PetalCentering' + Math.floor(Math.random() * 1e6);
const session = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
const { errors, page } = session;
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
if (TEXT !== 100) await page.evaluate((pct) => { document.documentElement.style.fontSize = `${(16 * pct) / 100}px`; window.dispatchEvent(new Event('resize')); }, TEXT);
await page.click('#account-menu-toggle');
await page.waitForFunction(() => document.querySelectorAll('#bud-modes button').length >= 5
  && [...document.querySelectorAll('#bud-modes button')].every((b) => Number(getComputedStyle(b).opacity) === 1), null, { timeout: 5000 });
await page.waitForTimeout(900);

const rows = await page.evaluate(() => {
  const hubBox = document.querySelector('#account-menu-toggle').getBoundingClientRect();
  const hub = { x: hubBox.left + hubBox.width / 2, y: hubBox.top + hubBox.height / 2 };
  const bodyStyle = getComputedStyle(document.body);
  const len = parseFloat(bodyStyle.getPropertyValue('--petal-len')) * (parseFloat(bodyStyle.getPropertyValue('--petal-scale')) || 1);
  const mid = parseFloat(bodyStyle.getPropertyValue('--petal-mid'));
  const bud = hubBox.width / 2;
  return [...document.querySelectorAll('#bud-modes button')].map((b) => {
    const cs = getComputedStyle(b);
    const turn = parseFloat(cs.getPropertyValue('--ring-a')) + (parseFloat(cs.getPropertyValue('--ring-flip')) || 0) * 180;
    const t = (turn * Math.PI) / 180;
    const u = { x: Math.cos(t), y: Math.sin(t) };
    // The block is the picture and its word together: the union of their boxes.
    const word = b.querySelector('.mode-nav-label');
    const range = document.createRange();
    const text = [...word.childNodes].filter((n) => n.nodeType === 3).pop();
    range.selectNodeContents(text);
    const boxes = [b.querySelector('.bud-icon').getBoundingClientRect(), range.getBoundingClientRect()];
    const left = Math.min(...boxes.map((r) => r.left)); const right = Math.max(...boxes.map((r) => r.right));
    const top = Math.min(...boxes.map((r) => r.top)); const bottom = Math.max(...boxes.map((r) => r.bottom));
    const d = { x: (left + right) / 2 - hub.x, y: (top + bottom) / 2 - hub.y };
    const wordBox = range.getBoundingClientRect();
    const petal = b.getBoundingClientRect();
    return {
      name: b.textContent.trim(), turn,
      perp: d.x * u.y - d.y * u.x, along: d.x * u.x + d.y * u.y,
      // the petal's base is bud/2 out, 130px further per step of petal scale (#4877)
      wantAlong: bud + ((parseFloat(bodyStyle.getPropertyValue('--petal-scale')) || 1) - 1) * 130 + len * mid, wordW: wordBox.width,
      wordInside: [[wordBox.left, wordBox.top], [wordBox.right, wordBox.top], [wordBox.left, wordBox.bottom], [wordBox.right, wordBox.bottom]]
        .every(([x, y]) => { const hit = document.elementFromPoint(x + (x < (wordBox.left + wordBox.right) / 2 ? 1 : -1), y + (y < (wordBox.top + wordBox.bottom) / 2 ? 1 : -1)); return hit && (hit === b || b.contains(hit)); }),
      petalW: petal.width, petalH: petal.height,
    };
  });
});
for (const r of rows) {
  console.log(`${r.name.padEnd(9)} turn ${String(Math.round(r.turn)).padStart(4)}  block off the centre line ${r.perp.toFixed(1).padStart(5)}px, out ${r.along.toFixed(1).padStart(5)}px (widest at ${r.wantAlong.toFixed(1)})  word ${r.wordW.toFixed(0)}px wide, inside: ${r.wordInside}`);
}
if (STILLS) await page.screenshot({ path: `${STILLS}/petals-${TEXT}.png` });
const MAX_PERP = Number(process.env.MAX_PERP || 3);
for (const r of rows) {
  check(Math.abs(r.perp) <= MAX_PERP, `${r.name}: the picture and word are on the petal's centre line (${r.perp.toFixed(1)}px off, at most ${MAX_PERP})`);
  check(Math.abs(r.along - r.wantAlong) <= 4, `${r.name}: they sit in the petal's widest part (${r.along.toFixed(1)}px out, widest at ${r.wantAlong.toFixed(1)})`);
  check(r.wordInside, `${r.name}: the whole word is inside its petal`);
}
await finish(session.browser, { pass, label: '#5301 petal centring', errors });
