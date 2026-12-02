// #5021 leaf a: the flower's head opens. Folded it is the green bud with the logo; with the menu open the bud gives way to
// the pollen centre (public/bud-pollen.svg) and when the menu folds the bud is back. Under prefers-reduced-motion the swap
// is at once (no transition at all).
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL = 'Bud Pollen Tester';
const session = await launchPage({ promptAnswer: LABEL });
const { errors, page } = session;
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });

const heads = () => page.evaluate(() => {
  const logo = document.querySelector('#account-menu-toggle .bud-logo');
  const pollen = document.querySelector('#account-menu-toggle .bud-pollen');
  return { logo: Number(getComputedStyle(logo).opacity), pollen: Number(getComputedStyle(pollen).opacity), pollenSrc: pollen.getAttribute('src'),
    pollenLoaded: pollen.complete && pollen.naturalWidth > 0, expanded: document.querySelector('#account-menu-toggle').getAttribute('aria-expanded') };
});

const folded = await heads();
check(folded.logo === 1 && folded.pollen === 0, `folded: the bud shows, the pollen centre does not (${JSON.stringify(folded)})`);
check(folded.pollenLoaded, 'the pollen centre picture loads');

await page.click('#account-menu-toggle');
await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#account-menu-toggle .bud-pollen')).opacity) === 1, null, { timeout: 5000 });
const open = await heads();
check(open.expanded === 'true' && open.logo === 0 && open.pollen === 1, `open: the pollen centre shows, the bud has given way (${JSON.stringify(open)})`);

await page.click('#account-menu-toggle');
await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#account-menu-toggle .bud-logo')).opacity) === 1, null, { timeout: 5000 });
const refolded = await heads();
check(refolded.pollen === 0, `folded again: the bud is back (${JSON.stringify(refolded)})`);

await page.emulateMedia({ reducedMotion: 'reduce' });
const motion = await page.evaluate(() => ({
  logo: getComputedStyle(document.querySelector('#account-menu-toggle .bud-logo')).transitionDuration,
  pollen: getComputedStyle(document.querySelector('#account-menu-toggle .bud-pollen')).transitionDuration,
}));
check(/^0s(, 0s)*$/.test(motion.logo) && /^0s(, 0s)*$/.test(motion.pollen), `reduced motion: the swap has no transition (${JSON.stringify(motion)})`);

await finish(session.browser, { pass: pass && errors.length === 0, label: '#5021 leaf a: the head opens to the pollen centre and folds back to the bud', errors });
