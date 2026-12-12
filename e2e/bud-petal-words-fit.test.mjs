// #5074: the word under each petal is whole inside its own petal. A petal's outline also decides where a tap lands, so a
// point of the word that is outside the outline hits something else: the test samples the corners and the middle of each
// word's box and asks which button is there. At 390 and 320 wide, and at doubled text. STILLS_DIR=<dir> also saves a picture of each.
import { launchPage, chooseIdentity } from './helpers.mjs';

const CASES = [
  { width: 390, height: 844, text: '' },
  { width: 320, height: 568, text: '' },
  { width: 390, height: 844, text: '200%' },
  { width: 844, height: 390, text: '' }, // #5079: a phone on its side, where the ring keeps the smaller petals
  { width: 740, height: 360, text: '' },
];
const STILLS = process.env.STILLS_DIR || '';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const allErrors = [];
let n = 0;
for (const c of CASES) {
  n += 1;
  const LABEL = `BudWordsFit${'ABCDE'[n - 1]}`; // a new account for each case
  const session = await launchPage({ promptAnswer: LABEL, viewport: { width: c.width, height: c.height } });
  const { errors, page } = session;
  await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
  await page.waitForSelector('body.shop-ready', { timeout: 15000 });
  await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
  if (c.text) await page.evaluate((t) => { document.documentElement.style.fontSize = t; window.dispatchEvent(new Event('resize')); }, c.text);
  await page.click('#account-menu-toggle');
  await page.waitForFunction(() => document.querySelectorAll('#bud-modes button').length === 6
    && [...document.querySelectorAll('#bud-modes button')].every((b) => Number(getComputedStyle(b).opacity) === 1), null, { timeout: 5000 });
  await page.waitForTimeout(1200);
  const tag = `${c.width}x${c.height}${c.text ? ` text ${c.text}` : ''}`;
  if (STILLS) await page.screenshot({ path: `${STILLS}/petal-words-${tag.replace(/ /g, '-')}.png` });
  const res = await page.evaluate(() => [...document.querySelectorAll('#bud-modes button')].filter((btn) => btn.getBoundingClientRect().width > 0).map((btn) => { // #5300: on a phone on its side the Assistant petal is not drawn (the half ring has no room for a sixth; Help keeps its entry)
    const label = btn.querySelector('.mode-nav-label');
    const node = [...label.childNodes].filter((x) => x.nodeType === 3).pop();
    const range = document.createRange();
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    const pts = [[r.left + 0.5, r.top + 2], [r.right - 0.5, r.top + 2], [r.left + 0.5, r.bottom - 2], [r.right - 0.5, r.bottom - 2],
      [r.left + 0.5, (r.top + r.bottom) / 2], [r.right - 0.5, (r.top + r.bottom) / 2], [(r.left + r.right) / 2, r.top + 0.5], [(r.left + r.right) / 2, r.bottom - 0.5]];
    const hits = pts.map(([x, y]) => document.elementFromPoint(x, y)).filter((e) => e?.closest('#bud-modes button') !== btn);
    const who = hits.map((e) => (e ? (e.closest('#bud-modes button')?.textContent.trim() || `${e.tagName}#${e.id}.${String(e.className).slice(0, 30)}`) : 'nothing'));
    return { name: label.textContent.trim(), miss: hits.length, who: [...new Set(who)].join('|'), w: Math.round(r.width) };
  }));
  for (const p of res) check(p.miss === 0, `${tag}: the word "${p.name}" (${p.w}px wide) is inside its petal (${p.miss} of 8 sample points outside, over ${p.who})`);
  allErrors.push(...errors);
  await session.browser.close();
}
console.log('page errors:', allErrors.length ? allErrors : 'none');
const ok = pass && allErrors.length === 0;
console.log(ok ? 'PASS: #5074: every petal word is inside its petal' : 'FAIL: #5074: every petal word is inside its petal');
process.exit(ok ? 0 : 1);
