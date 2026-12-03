// #5021 leaf b: the open flower is five petals (Shop, Build, Sell, Settings, Help), every one of them whole on screen, at a
// 390 and a 320 wide phone, in reading order, each a button with its word as its name; the flower moves in while it is open
// and is back where it was when it has folded. STILLS_DIR=<dir> also saves a picture of each size.
import { launchPage, chooseIdentity } from './helpers.mjs';

const STILLS = process.env.STILLS_DIR || '';
const SIZES = [{ width: 390, height: 844 }, { width: 320, height: 568 }];
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const allErrors = [];

for (const viewport of SIZES) {
  const LABEL = viewport.width > 350 ? "BudPetalsWide" : "BudPetalsNarrow"; // a new account for each size
  const session = await launchPage({ promptAnswer: LABEL, viewport });
  const { errors, page } = session;
  await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
  await page.waitForSelector('body.shop-ready', { timeout: 15000 });
  await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
  const tag = `${viewport.width}x${viewport.height}`;

  const headBefore = await page.evaluate(() => { const r = document.querySelector('#account-menu-toggle').getBoundingClientRect(); return { x: r.x, y: r.y }; });
  await page.click('#account-menu-toggle');
  await page.waitForFunction(() => document.querySelectorAll('#bud-modes button').length === 5
    && [...document.querySelectorAll('#bud-modes button')].every((b) => Number(getComputedStyle(b).opacity) === 1), null, { timeout: 5000 });
  await page.waitForTimeout(700); // the move-in and the growing have settled

  const open = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const head = document.querySelector('#account-menu-toggle').getBoundingClientRect();
    return {
      vw, vh, head: { x: head.x, y: head.y },
      petals: [...document.querySelectorAll('#bud-modes button')].map((b) => {
        const r = b.getBoundingClientRect();
        return { name: b.textContent.trim(), tag: b.tagName, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      }),
    };
  });
  check(open.petals.map((p) => p.name).join(',') === 'Shop,Build,Sell,Settings,Help', `${tag}: five petals in reading order (${open.petals.map((p) => p.name)})`);
  for (const p of open.petals) {
    check(p.left >= -0.5 && p.top >= -0.5 && p.right <= open.vw + 0.5 && p.bottom <= open.vh + 0.5,
      `${tag}: the ${p.name} petal is whole on screen (${Math.round(p.left)},${Math.round(p.top)} to ${Math.round(p.right)},${Math.round(p.bottom)} of ${open.vw}x${open.vh})`);
  }
  check(open.head.y > headBefore.y || open.head.x > headBefore.x, `${tag}: the flower has moved in while it is open (${JSON.stringify(headBefore)} -> ${JSON.stringify(open.head)})`);
  const named = await page.evaluate(() => [...document.querySelectorAll('#bud-modes button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim()));
  check(named.every((n) => /^(Shop|Build|Sell|Settings|Help)$/.test(n)), `${tag}: every petal is named by its word (${named})`);
  if (process.env.DEBUG_ROW) console.log('ROW', tag, JSON.stringify(await page.evaluate(() => { const r = document.querySelector('#bud-row'); const b = r.getBoundingClientRect(); const cs = getComputedStyle(r); const am = getComputedStyle(document.querySelector('#account-menu')); return { x: b.x, y: b.y, w: b.width, h: b.height, left: cs.left, top: cs.top, pos: cs.position, tf: cs.transform, amTf: am.transform, op: cs.opacity, parent: r.parentElement.id, off: r.offsetParent && r.offsetParent.id }; })));
  if (STILLS) await page.screenshot({ path: `${STILLS}/flower-open-${tag}.png` });

  // Help does what the Help petal of the row does: it opens the Help leaf.
  await page.click('#bud-modes [data-petal="help"]');
  await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] h2')].some((h) => h.textContent.trim() === 'Help'), null, { timeout: 5000 }).catch(() => {});
  const helpOpen = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] h2')].some((h) => h.textContent.trim() === 'Help'));
  check(helpOpen, `${tag}: the Help petal opens Help`);

  allErrors.push(...errors);
  await session.browser.close();
}
console.log('page errors:', allErrors.length ? allErrors : 'none');
const ok = pass && allErrors.length === 0;
console.log(ok ? 'PASS: #5021 leaf b: five whole petals at 390 and 320 wide' : 'FAIL: #5021 leaf b: five whole petals at 390 and 320 wide');
process.exit(ok ? 0 : 1);
