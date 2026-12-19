// #5253 left item 3: nothing lies over a petal. In the open flower every petal's word, and its own middle, must be the
// topmost thing at that point, so no petal is hidden or half hidden under its neighbour, the head or a leaf. Petals are tilted,
// so their boxes overlap by nature; what a person sees is what is drawn at a point, which is what is tested here. Portrait only:
// a phone on its side still keeps the half ring (the landscape question stays open on the issue).
import { launchPage, chooseIdentity } from './helpers.mjs';

const SIZES = [{ width: 390, height: 844 }, { width: 320, height: 568 }];
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const allErrors = [];

for (const viewport of SIZES) {
  const LABEL = viewport.width > 350 ? 'PetalsClearWide' : 'PetalsClearNarrow';
  const session = await launchPage({ promptAnswer: LABEL, viewport });
  const { errors, page } = session;
  await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
  await page.waitForSelector('body.shop-ready', { timeout: 15000 });
  await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
  const tag = `${viewport.width}x${viewport.height}`;
  await page.click('#account-menu-toggle');
  await page.waitForFunction(() => document.querySelectorAll('#bud-modes button').length === 6
    && [...document.querySelectorAll('#bud-modes button')].every((b) => Number(getComputedStyle(b).opacity) === 1), null, { timeout: 5000 });
  await page.waitForTimeout(900); // the move-in, the growing and the unfurling have settled

  const covered = await page.evaluate(() => [...document.querySelectorAll('#bud-modes button')].map((btn) => {
    const word = btn.querySelector('.mode-nav-label, .ring-petal-label, span:last-child') || btn;
    const w = word.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const topAt = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && btn.contains(e); };
    return {
      name: btn.textContent.trim(),
      wordTop: topAt(w.left + w.width / 2, w.top + w.height / 2),
      middleTop: topAt(b.left + b.width / 2, b.top + b.height / 2),
    };
  }));
  check(covered.length === 6, `${tag}: six petals are drawn`);
  for (const p of covered) {
    check(p.wordTop, `${tag}: the word of the ${p.name} petal is the topmost thing at its centre`);
    check(p.middleTop, `${tag}: the middle of the ${p.name} petal is not covered by a neighbour`);
  }
  allErrors.push(...errors);
  await session.browser.close();
}
console.log('page errors:', allErrors.length ? allErrors : 'none');
const ok = pass && allErrors.length === 0;
console.log(ok ? 'PASS: #5253 no petal is covered at 390 and 320 wide' : 'FAIL: #5253 no petal is covered at 390 and 320 wide');
process.exit(ok ? 0 : 1);
